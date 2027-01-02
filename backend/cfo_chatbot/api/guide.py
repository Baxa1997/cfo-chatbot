"""
The CFO.uz web app has a chat of its own, so it uses this instead of the widget. Its users are signed in:
a question comes with the person's CFO token, which is checked with the CFO API and not kept.
"""

import json
import logging
import re

from fastapi import APIRouter, Request

from ..ai import Task
from ..auth import RateLimiter
from ..cfo import mask_numbers, shorten
from ..chat import Incoming
from ..db import Row
from ..errors import ApiError
from .common import Services, after
from .schemas import GuideQuestion

log = logging.getLogger(__name__)


def _operator_state(conversation: Row) -> str:
    if conversation["mode"] == "operator":
        return "active"
    return "waiting" if conversation["needs_operator"] else "none"


def guide_routes(services: Services) -> APIRouter:
    router = APIRouter(prefix="/api/guide")
    db, chat, cfo = services.db, services.chat, services.cfo
    question_limit = RateLimiter(30, 10 * 60)
    token_limit = RateLimiter(30, 60)

    async def person_asking(request: Request, api: str) -> str:
        bearer = re.fullmatch(r"bearer\s+(\S+)", request.headers.get("authorization", "").strip(), re.I)
        if not bearer:
            raise ApiError(401, "login_required")
        token = bearer[1]
        if not cfo.known(token, api) and not token_limit.allow(services.client_ip(request)):
            raise ApiError(429, "too_many_requests")
        try:
            person = await cfo.check(token, api)
        except ApiError:
            raise
        except Exception as error:
            log.error("The CFO API could not check a token: %s: %s", type(error).__name__, error)
            raise ApiError(502, "cfo_unreachable") from error
        if not person:
            raise ApiError(401, "login_required")
        return person

    @router.post("/chat")
    async def ask(request: Request, question: GuideQuestion, key: str = ""):
        assistant = services.assistant_for_key(request, key)
        # The app takes a 503 to mean that there is no assistant, and stops asking until it is loaded again.
        if not cfo.connected(assistant["id"]):
            raise ApiError(503, "not_connected")
        if not question_limit.allow(await person_asking(request, question.api.rstrip("/"))):
            raise ApiError(429, "too_many_requests")

        received = await chat.receive(
            assistant,
            Incoming(
                mask_numbers(question.question),
                question.lang,
                conversation_id=question.conversation,
                page=question.page,
                page_context=json.dumps({"address": question.page}, ensure_ascii=False, separators=(",", ":"))
                if question.page
                else None,
                tasks=[Task(task.id, task.title, task.about) for task in question.tasks],
            ),
        )
        answer = received.answer
        return {
            "covered": bool(answer and answer.answered),
            "answer": shorten(answer.text) if answer else "",
            "articles": cfo.articles(answer.source_ids, question.lang) if answer else [],
            "tour": answer.task if answer else None,
            "conversation": received.conversation_id,
            "operator": _operator_state(services.one("conversations", received.conversation_id)),
        }

    # For an operator's replies, and for the whole conversation after a reload. Like in the widget,
    # the id is enough: it is a random UUID that only the visitor's browser holds.
    @router.get("/chat")
    async def read(request: Request, key: str = "", conversation: str = ""):
        found = chat.find(services.assistant_for_key(request, key), conversation)
        if not found:
            raise ApiError(404, "not_found")
        messages = db.all(
            "SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id", found["id"], after(request)
        )
        return {
            "operator": _operator_state(found),
            "messages": [
                {
                    "id": message["id"],
                    "from": message["role"],
                    "text": shorten(message["content"]) if message["role"] == "assistant" else message["content"],
                }
                for message in messages
            ],
        }

    return router
