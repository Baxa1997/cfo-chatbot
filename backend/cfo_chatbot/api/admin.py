"""The dashboard's API: everything about the projects. Who may call what is decided in access.py."""

import json
import re
from datetime import UTC, datetime, time, timedelta
from typing import Any

from fastapi import APIRouter, Request, UploadFile
from starlette.responses import Response

from ..ai import Question
from ..db import KNOWLEDGE_LIMIT, Row, iso, new_id, now
from ..errors import ApiError
from ..ingest import fetch_page, text_from_file
from .access import projects_of
from .common import Services
from .schemas import (
    AssistantChange,
    ConversationChange,
    KnowledgeChange,
    LeadChange,
    NewAssistant,
    NewKnowledge,
    NewTestQuestions,
    OperatorReply,
    Site,
    TelegramAccess,
    TelegramToken,
    TelegramUserChange,
    TestQuestion,
    TestRunStart,
    Trial,
)

OK = {"ok": True}


def csv_cell(value: str) -> str:
    """Quotes a CSV cell and stops spreadsheets from running it as a formula."""
    safe = f"'{value}" if re.match(r"[=+\-@\t\r]", value) else value
    return '"' + safe.replace('"', '""') + '"'


def admin_routes(services: Services) -> APIRouter:
    router = APIRouter(prefix="/api/admin")
    _assistants(router, services)
    _conversations(router, services)
    _leads(router, services)
    _knowledge(router, services)
    _channels(router, services)
    _tests(router, services)
    return router


def _assistants(router: APIRouter, services: Services) -> None:
    db, one = services.db, services.one

    @router.get("/assistants")
    async def list_assistants(request: Request):
        user = request.state.user
        assistants = db.all("SELECT * FROM assistants ORDER BY created_at")
        if user.role != "owner":
            own = projects_of(db, user.id)
            assistants = [assistant for assistant in assistants if assistant["id"] in own]
        return {
            "live": services.responder.live,
            "user": {"name": user.name, "role": user.role},
            "assistants": assistants,
        }

    @router.post("/assistants")
    async def add_assistant(given: NewAssistant):
        return db.create_assistant(name=given.name)

    @router.patch("/assistants/{assistant_id}")
    async def change_assistant(assistant_id: str, change: AssistantChange):
        one("assistants", assistant_id)
        db.update("assistants", assistant_id, change.given())
        return one("assistants", assistant_id)

    @router.delete("/assistants/{assistant_id}")
    async def remove_assistant(assistant_id: str):
        one("assistants", assistant_id)
        services.telegram.stop(assistant_id)
        db.run("DELETE FROM assistants WHERE id = ?", assistant_id)
        services.index.invalidate(assistant_id)
        return OK

    @router.get("/assistants/{assistant_id}/overview")
    async def overview(assistant_id: str, days: str = "30"):
        one("assistants", assistant_id)
        length = int(days) if days in ("7", "30", "90") else 30
        start = datetime.combine(datetime.now(UTC).date() - timedelta(days=length - 1), time(), UTC)
        since = iso(start)

        def count(query: str, *params: Any) -> int:
            row = db.get(f"SELECT COUNT(*) n FROM {query}", assistant_id, *params)
            return row["n"] if row else 0

        replies = """messages m JOIN conversations c ON c.id = m.conversation_id
            WHERE c.assistant_id = ? AND m.role = 'assistant' AND m.created_at >= ?"""
        per_day = {
            row["day"]: row["n"]
            for row in db.all(
                """SELECT substr(created_at, 1, 10) day, COUNT(*) n FROM conversations
                   WHERE assistant_id = ? AND created_at >= ? GROUP BY day""",
                assistant_id,
                since,
            )
        }
        dates = [(start + timedelta(days=i)).date().isoformat() for i in range(length)]
        return {
            "conversations": count("conversations WHERE assistant_id = ? AND created_at >= ?", since),
            "replies": count(replies, since),
            "answered": count(f"{replies} AND m.answered = 1", since),
            "waiting": count("conversations WHERE assistant_id = ? AND needs_operator = 1"),
            "newLeads": count("leads WHERE assistant_id = ? AND status = 'new'"),
            "daily": [{"date": date, "count": per_day.get(date, 0)} for date in dates],
            # The question that came right before each "not found" reply.
            "unanswered": db.all(
                """SELECT q.id, q.content question, q.conversation_id, q.created_at FROM messages m
                   JOIN conversations c ON c.id = m.conversation_id
                   JOIN messages q ON q.id = (SELECT MAX(id) FROM messages
                     WHERE conversation_id = m.conversation_id AND id < m.id AND role = 'user')
                   WHERE c.assistant_id = ? AND m.answered = 0 AND m.created_at >= ?
                   ORDER BY m.id DESC LIMIT 8""",
                assistant_id,
                since,
            ),
        }

    @router.post("/assistants/{assistant_id}/test")
    async def try_out(assistant_id: str, trial: Trial):
        history = [message.model_dump() for message in trial.history]
        answer = await services.responder.answer(
            Question(one("assistants", assistant_id), trial.text, trial.lang, history)
        )
        return {
            "text": answer.text,
            "answered": answer.answered,
            "needsOperator": answer.needs_operator,
            "sources": answer.sources,
            "sourceIds": answer.source_ids,
        }


def _conversations(router: APIRouter, services: Services) -> None:
    db, one = services.db, services.one

    @router.get("/assistants/{assistant_id}/conversations")
    async def list_conversations(assistant_id: str):
        return db.all(
            """SELECT c.*,
                 (SELECT content FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) last_message
               FROM conversations c WHERE assistant_id = ? ORDER BY updated_at DESC LIMIT 500""",
            assistant_id,
        )

    @router.post("/assistants/{assistant_id}/conversations/read")
    async def mark_all_read(assistant_id: str):
        db.run("UPDATE conversations SET unread = 0 WHERE assistant_id = ?", assistant_id)
        return OK

    @router.get("/conversations/{conversation_id}/messages")
    async def messages(conversation_id: str):
        one("conversations", conversation_id)
        db.update("conversations", conversation_id, {"unread": 0})
        rows = db.all("SELECT * FROM messages WHERE conversation_id = ? ORDER BY id", conversation_id)
        return [{**row, "sources": json.loads(row["sources"])} for row in rows]

    @router.patch("/conversations/{conversation_id}")
    async def change_conversation(conversation_id: str, change: ConversationChange):
        one("conversations", conversation_id)
        db.update("conversations", conversation_id, {"mode": change.mode, "needs_operator": 0})
        return one("conversations", conversation_id)

    @router.post("/conversations/{conversation_id}/reply")
    async def reply(conversation_id: str, given: OperatorReply):
        one("conversations", conversation_id)
        # Sent first, so a reply that didn't arrive isn't shown as sent.
        await services.telegram.deliver(conversation_id, given.text)
        db.add_message(conversation_id, "operator", given.text)
        db.update("conversations", conversation_id, {"mode": "operator", "needs_operator": 0, "updated_at": now()})
        return OK


def _leads(router: APIRouter, services: Services) -> None:
    db = services.db

    def leads(assistant_id: str) -> list[Row]:
        return db.all("SELECT * FROM leads WHERE assistant_id = ? ORDER BY created_at DESC", assistant_id)

    @router.get("/assistants/{assistant_id}/leads")
    async def list_leads(assistant_id: str):
        return leads(assistant_id)

    @router.get("/assistants/{assistant_id}/leads.csv")
    async def leads_csv(assistant_id: str):
        columns = ["created_at", "status", "name", "contact", "request"]
        rows = [",".join(csv_cell(lead[column]) for column in columns) for lead in leads(assistant_id)]
        return Response(
            # The BOM makes Excel read Cyrillic correctly.
            "\ufeff" + "\r\n".join([",".join(columns), *rows]),
            media_type="text/csv",
            headers={"content-disposition": 'attachment; filename="requests.csv"'},
        )

    @router.patch("/leads/{lead_id}")
    async def change_lead(lead_id: str, change: LeadChange):
        services.one("leads", lead_id)
        db.update("leads", lead_id, {"status": change.status})
        return services.one("leads", lead_id)


def _knowledge(router: APIRouter, services: Services) -> None:
    db, one, index = services.db, services.one, services.index

    def check_space(assistant_id: str, adding: int, replacing: str = "") -> None:
        row = db.get(
            "SELECT COALESCE(SUM(LENGTH(content)), 0) n FROM knowledge WHERE assistant_id = ? AND id != ?",
            assistant_id,
            replacing,
        )
        if (row["n"] if row else 0) + adding > KNOWLEDGE_LIMIT:
            raise ApiError(413, "knowledge_full")

    def add(assistant_id: str, entry: Row) -> Row:
        one("assistants", assistant_id)
        check_space(assistant_id, len(entry["content"]))
        knowledge_id = new_id()
        db.insert("knowledge", {**entry, "id": knowledge_id, "assistant_id": assistant_id, "updated_at": now()})
        index.invalidate(assistant_id)
        return one("knowledge", knowledge_id)

    def add_import(assistant_id: str, kind: str, title: str, source: str, content: str) -> Row:
        entry = {"kind": kind, "title": title, "source": source, "content": content}
        return add(assistant_id, {**entry, "priority": 1, "status": "published"})

    @router.get("/assistants/{assistant_id}/knowledge")
    async def list_knowledge(assistant_id: str):
        return {
            "limit": KNOWLEDGE_LIMIT,
            "search": index.status(assistant_id),
            "entries": db.all(
                """SELECT id, kind, title, source, priority, status, updated_at, LENGTH(content) size,
                     substr(content, 1, 200) preview
                   FROM knowledge WHERE assistant_id = ? ORDER BY updated_at DESC""",
                assistant_id,
            ),
        }

    @router.post("/assistants/{assistant_id}/knowledge")
    async def add_knowledge(assistant_id: str, entry: NewKnowledge):
        return add(assistant_id, entry.given())

    @router.post("/assistants/{assistant_id}/knowledge/file")
    async def add_file(assistant_id: str, file: UploadFile):
        name = file.filename or ""
        content = await text_from_file(name, await file.read())
        return add_import(assistant_id, "file", re.sub(r"\.[^.]+\Z", "", name), name, content)

    @router.post("/assistants/{assistant_id}/knowledge/site")
    async def add_site(assistant_id: str, given: Site):
        return add_import(assistant_id, "site", given.url, given.url, await fetch_page(given.url))

    @router.get("/knowledge/{knowledge_id}")
    async def get_knowledge(knowledge_id: str):
        return one("knowledge", knowledge_id)

    @router.patch("/knowledge/{knowledge_id}")
    async def change_knowledge(knowledge_id: str, change: KnowledgeChange):
        assistant_id = one("knowledge", knowledge_id)["assistant_id"]
        row = change.given()
        if "content" in row:
            check_space(assistant_id, len(row["content"]), knowledge_id)
        db.update("knowledge", knowledge_id, {**row, "updated_at": now()})
        index.invalidate(assistant_id)
        return one("knowledge", knowledge_id)

    @router.delete("/knowledge/{knowledge_id}")
    async def remove_knowledge(knowledge_id: str):
        entry = one("knowledge", knowledge_id)
        db.run("DELETE FROM knowledge WHERE id = ?", knowledge_id)
        index.invalidate(entry["assistant_id"])
        return OK


def _channels(router: APIRouter, services: Services) -> None:
    db, one, telegram, cfo = services.db, services.one, services.telegram, services.cfo

    @router.get("/assistants/{assistant_id}/telegram")
    async def telegram_status(assistant_id: str):
        return telegram.status(assistant_id)

    @router.post("/assistants/{assistant_id}/telegram")
    async def connect_telegram(assistant_id: str, given: TelegramToken):
        one("assistants", assistant_id)
        await telegram.connect(assistant_id, given.token)
        return telegram.status(assistant_id)

    @router.patch("/assistants/{assistant_id}/telegram")
    async def change_telegram(assistant_id: str, given: TelegramAccess):
        db.run("UPDATE telegram_bots SET access = ? WHERE assistant_id = ?", given.access, assistant_id)
        return telegram.status(assistant_id)

    @router.delete("/assistants/{assistant_id}/telegram")
    async def disconnect_telegram(assistant_id: str):
        telegram.disconnect(assistant_id)
        return OK

    @router.patch("/telegram-users/{user_id}")
    async def change_telegram_user(user_id: str, change: TelegramUserChange):
        await telegram.set_user(one("telegram_users", user_id), change.status, change.notify)
        return OK

    @router.get("/assistants/{assistant_id}/cfo")
    async def cfo_status(assistant_id: str):
        return cfo.status(assistant_id)

    # Connects, or copies the Knowledge Base again if it is connected already.
    @router.post("/assistants/{assistant_id}/cfo")
    async def connect_cfo(assistant_id: str):
        one("assistants", assistant_id)
        await cfo.connect(assistant_id)
        return cfo.status(assistant_id)

    @router.delete("/assistants/{assistant_id}/cfo")
    async def disconnect_cfo(assistant_id: str):
        cfo.disconnect(assistant_id)
        return OK


def _tests(router: APIRouter, services: Services) -> None:
    one, evals = services.one, services.evals

    @router.get("/assistants/{assistant_id}/tests")
    async def test_status(assistant_id: str):
        return evals.status(assistant_id)

    @router.post("/assistants/{assistant_id}/tests")
    async def add_questions(assistant_id: str, given: NewTestQuestions):
        one("assistants", assistant_id)
        if not evals.add(assistant_id, [question.model_dump() for question in given.questions]):
            raise ApiError(400, "too_many_questions")
        return evals.status(assistant_id)

    @router.post("/assistants/{assistant_id}/tests/run")
    async def run_tests(assistant_id: str, given: TestRunStart):
        # Goes on in the background: with many questions it takes minutes.
        evals.start(one("assistants", assistant_id), given.lang, services.cfo.connected(assistant_id))
        return evals.status(assistant_id)

    @router.patch("/tests/{question_id}")
    async def change_question(question_id: str, question: TestQuestion):
        one("test_questions", question_id)
        evals.change(question_id, question.model_dump())
        return OK

    @router.delete("/tests/{question_id}")
    async def remove_question(question_id: str):
        one("test_questions", question_id)
        services.db.run("DELETE FROM test_questions WHERE id = ?", question_id)
        return OK
