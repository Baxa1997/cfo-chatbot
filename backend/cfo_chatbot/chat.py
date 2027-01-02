"""Handles a user's message the same way for every channel."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass

from .ai import Answer, Question, Responder, Task
from .db import Db, Row, new_id, now

HISTORY_LENGTH = 20


@dataclass
class Incoming:
    text: str
    lang: str
    conversation_id: str | None = None
    visitor: str = ""
    """The person's name, when the channel knows it."""
    page: str = ""
    page_context: str | None = None
    tasks: Sequence[Task] | None = None
    on_start: Callable[[str], None] | None = None
    """Called with the id of a new conversation before the answer is written."""


@dataclass
class Received:
    conversation_id: str
    messages: list[Row]
    """The user's message and the reply, if there is one."""
    answer: Answer | None
    """What the AI said about its reply. None while an operator has the conversation."""


class Chat:
    def __init__(self, db: Db, responder: Responder):
        self._db = db
        self._responder = responder
        self.on_needs_operator: Callable[[Row, Row, str], None] | None = None
        """Called with the assistant, the conversation and the question when a user starts waiting for a person."""

    def find(self, assistant: Row, conversation_id: str) -> Row | None:
        return self._db.get(
            "SELECT * FROM conversations WHERE id = ? AND assistant_id = ?", conversation_id, assistant["id"]
        )

    def _begin(self, assistant: Row, incoming: Incoming) -> Row:
        conversation_id = new_id()
        moment = now()
        self._db.insert(
            "conversations",
            {
                "id": conversation_id,
                "assistant_id": assistant["id"],
                "visitor": incoming.visitor or f"#{conversation_id[:4].upper()}",
                "lang": incoming.lang,
                "page_url": incoming.page,
                "created_at": moment,
                "updated_at": moment,
            },
        )
        if incoming.on_start:
            incoming.on_start(conversation_id)
        conversation = self.find(assistant, conversation_id)
        assert conversation
        return conversation

    async def receive(self, assistant: Row, incoming: Incoming) -> Received:
        """Stores the message and the reply, and gives both."""
        db = self._db
        conversation = self.find(assistant, incoming.conversation_id) if incoming.conversation_id else None
        conversation = conversation or self._begin(assistant, incoming)
        conversation_id = conversation["id"]

        history = db.all(
            "SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?", conversation_id, HISTORY_LENGTH
        )[::-1]
        first = db.add_message(conversation_id, "user", incoming.text)
        db.update("conversations", conversation_id, {"unread": 1, "updated_at": now(), "lang": incoming.lang})

        given = None
        # While an operator has the conversation, the AI stays out of it.
        if conversation["mode"] == "ai":
            answer = await self._responder.answer(
                Question(assistant, incoming.text, incoming.lang, history, incoming.page_context, incoming.tasks)
            )
            # An operator may have taken over while the answer was being written.
            current = self.find(assistant, conversation_id)
            if current and current["mode"] == "ai":
                given = answer
                db.add_message(
                    conversation_id, "assistant", answer.text, answered=answer.answered, sources=answer.sources
                )
                waiting = bool(current["needs_operator"])
                db.update(
                    "conversations",
                    conversation_id,
                    {"updated_at": now(), "needs_operator": int(answer.needs_operator or waiting)},
                )
                if answer.needs_operator and not waiting and self.on_needs_operator:
                    self.on_needs_operator(assistant, current, incoming.text)

        messages = db.all(
            "SELECT * FROM messages WHERE conversation_id = ? AND id >= ? ORDER BY id", conversation_id, first
        )
        return Received(conversation_id, messages, given)
