"""Test questions: asks an assistant its owner's questions and says which answers are right."""

import asyncio
import json
import logging
from collections.abc import Sequence
from typing import Any

from .ai import Question, Responder
from .db import Db, Row, new_id, now
from .search import KnowledgeIndex

log = logging.getLogger(__name__)

QUESTION_LIMIT = 200
"""Questions that one assistant may have."""
KEPT_RUNS = 20
AT_ONCE = 4

# Why an answer passed or not, when it isn't Claude who says so. The dashboard translates them.
ANSWERED_UNKNOWN = "answered_unknown"  # It should have said that it doesn't know.
NO_ANSWER = "no_answer"  # It said that it doesn't know, but the documents should cover it.
FOUND_ONLY = "found_only"  # It found an answer, and there is no right answer to compare it with.
NO_CLAUDE = "no_claude"  # It found an answer, but without Claude nobody can compare it.
UNAVAILABLE = "unavailable"  # Claude could not be asked.


class Evals:
    def __init__(self, db: Db, index: KnowledgeIndex, responder: Responder):
        self._db = db
        self._index = index
        self._responder = responder
        self._tasks: set[asyncio.Task[None]] = set()
        # Cut short when the server stopped. Half a score says nothing.
        db.run("DELETE FROM test_runs WHERE finished_at = ''")

    def _questions(self, assistant_id: str) -> list[Row]:
        query = "SELECT * FROM test_questions WHERE assistant_id = ? ORDER BY created_at, rowid"
        return self._db.all(query, assistant_id)

    def status(self, assistant_id: str) -> Row:
        last: dict[str, Row] = {}
        # Whether it passed the time before that it could be checked.
        before: dict[str, str] = {}
        for result in self._db.all(
            """SELECT r.* FROM test_results r JOIN test_questions q ON q.id = r.question_id
               WHERE q.assistant_id = ? ORDER BY r.run_id""",
            assistant_id,
        ):
            earlier = last.get(result["question_id"])
            if earlier and earlier["status"] != "unchecked":
                before[result["question_id"]] = earlier["status"]
            last[result["question_id"]] = result

        questions = []
        for question in self._questions(assistant_id):
            row = {key: question[key] for key in ("id", "question", "expected", "known")}
            result = last.get(question["id"])
            # It passed the time before, and doesn't now.
            row["worse"] = bool(result) and result["status"] == "failed" and before.get(question["id"]) == "passed"
            if result:
                row["result"] = {key: result[key] for key in ("status", "code", "note", "answer")}
                row["result"]["sources"] = json.loads(result["sources"])
            questions.append(row)
        return {
            "limit": QUESTION_LIMIT,
            "live": self._responder.live,
            "search": self._index.status(assistant_id),
            "runs": self._db.all(
                "SELECT * FROM test_runs WHERE assistant_id = ? ORDER BY id DESC LIMIT 10", assistant_id
            ),
            "questions": questions,
        }

    def add(self, assistant_id: str, questions: Sequence[Row]) -> bool:
        """False if there would be too many."""
        if len(self._questions(assistant_id)) + len(questions) > QUESTION_LIMIT:
            return False
        with self._db.transaction():
            for question in questions:
                row = {"id": new_id(), "assistant_id": assistant_id, "created_at": now(), **_to_row(question)}
                self._db.insert("test_questions", row)
        return True

    def change(self, question_id: str, question: Row) -> None:
        self._db.update("test_questions", question_id, _to_row(question))
        # They were about the question as it was.
        self._db.run("DELETE FROM test_results WHERE question_id = ?", question_id)

    def start(self, assistant: Row, lang: str, app_help: bool) -> asyncio.Task[None] | None:
        """
        Starts a run in the background. None if there is nothing to ask or one is running already.
        `app_help`: the assistant answers in an application's own chat, which changes how it is told to answer.
        """
        questions = self._questions(assistant["id"])
        running = self._db.get("SELECT 1 FROM test_runs WHERE assistant_id = ? AND finished_at = ''", assistant["id"])
        if running or not questions:
            return None
        run = self._db.insert(
            "test_runs", {"assistant_id": assistant["id"], "total": len(questions), "started_at": now()}
        )
        task = asyncio.create_task(self._run(run, assistant, questions, lang, app_help))
        # Python may forget a task that nothing refers to.
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    async def _run(self, run: int, assistant: Row, questions: list[Row], lang: str, app_help: bool) -> None:
        db = self._db
        try:
            # Documents that were just changed are found by words only for a while, which would lower the score.
            while self._index.status(assistant["id"])["state"] == "preparing":  # noqa: ASYNC110
                await asyncio.sleep(0.5)
            queue = iter(questions)
            await asyncio.gather(*(self._work(run, assistant, queue, lang, app_help) for _ in range(AT_ONCE)))
            db.run("UPDATE test_runs SET finished_at = ? WHERE id = ?", now(), run)
            db.run(
                """DELETE FROM test_runs WHERE assistant_id = ? AND id NOT IN
                     (SELECT id FROM test_runs WHERE assistant_id = ? ORDER BY id DESC LIMIT ?)""",
                assistant["id"], assistant["id"], KEPT_RUNS,
            )  # fmt: skip
        except Exception:
            log.exception("A test run stopped")
            db.run("DELETE FROM test_runs WHERE id = ?", run)

    async def _work(self, run: int, assistant: Row, queue: Any, lang: str, app_help: bool) -> None:
        db = self._db
        for question in queue:
            outcome = await self._check(assistant, question, lang, app_help)
            current = db.get("SELECT * FROM test_questions WHERE id = ?", question["id"])
            # Changed or deleted in the meantime, or the whole assistant was.
            if current != question or not db.get("SELECT 1 FROM test_runs WHERE id = ?", run):
                db.run("UPDATE test_runs SET total = total - 1 WHERE id = ?", run)
                continue
            db.insert("test_results", {"run_id": run, "question_id": question["id"], **outcome})
            passed = int(outcome["status"] == "passed")
            db.run("UPDATE test_runs SET done = done + 1, passed = passed + ? WHERE id = ?", passed, run)

    async def _check(self, assistant: Row, question: Row, lang: str, app_help: bool) -> Row:
        answer = await self._responder.answer(
            Question(assistant, question["question"], assistant["default_lang"], tasks=() if app_help else None)
        )

        def outcome(status: str, code: str = "", note: str = "") -> Row:
            sources = json.dumps(answer.sources, ensure_ascii=False)
            return {"status": status, "code": code, "note": note, "answer": answer.text, "sources": sources}

        # An answer that could not be written must not count as an honest "I don't know".
        if answer.failed:
            return outcome("unchecked", UNAVAILABLE)
        if not question["known"]:
            return outcome("failed", ANSWERED_UNKNOWN) if answer.answered else outcome("passed")
        if not answer.answered:
            return outcome("failed", NO_ANSWER)
        if not question["expected"]:
            return outcome("passed", FOUND_ONLY)
        if not self._responder.live:
            return outcome("unchecked", NO_CLAUDE)
        try:
            verdict = await self._responder.judge(question["question"], question["expected"], answer.text, lang)
        except Exception as error:
            log.error("An answer could not be checked: %s", error)
            return outcome("unchecked", UNAVAILABLE)
        return outcome("passed" if verdict.passed else "failed", note=verdict.reason)


def _to_row(question: Row) -> Row:
    known = question["known"]
    return {"question": question["question"], "expected": question["expected"] if known else "", "known": int(known)}
