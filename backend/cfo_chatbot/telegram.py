"""Runs one Telegram bot per assistant, using long polling."""

import asyncio
import contextlib
import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urljoin

import httpx
from pydantic import BaseModel, Field, ValidationError

from .auth import RateLimiter
from .chat import Chat, Incoming
from .db import Db, Row, now
from .errors import TelegramError

log = logging.getLogger(__name__)
# It would log every address, and Telegram's addresses contain the bot's token.
logging.getLogger("httpx").setLevel(logging.WARNING)

TEXT = {
    "uz": {
        "welcome": "Salom! Moliyaviy ma'lumotlar bo'yicha savolingizni yozing.",
        "pending": "Bu bot yopiq. So'rovingiz administratorga yuborildi, tasdiqlangach xabar beramiz.",
        "approved": "Sizga ruxsat berildi. Savolingizni yozing.",
        "text_only": "Men faqat matnli xabarlarni tushunaman.",
        "busy": "Xabarlar juda ko'p. Bir daqiqadan keyin yozing.",
        "fresh": "Yangi suhbat boshlandi. Savolingizni yozing.",
        "needs_operator": "Foydalanuvchiga operator kerak",
    },
    "ru": {
        "welcome": "Здравствуйте! Задайте вопрос о финансовых данных.",
        "pending": "Это закрытый бот. Запрос отправлен администратору, мы напишем, когда доступ откроют.",
        "approved": "Вам открыли доступ. Задайте свой вопрос.",
        "text_only": "Я понимаю только текстовые сообщения.",
        "busy": "Слишком много сообщений. Напишите через минуту.",
        "fresh": "Начат новый диалог. Задайте свой вопрос.",
        "needs_operator": "Пользователю нужен оператор",
    },
    "en": {
        "welcome": "Hello! Ask a question about the financial data.",
        "pending": "This bot is private. Your request went to the administrator, "
        "and we'll message you once it's approved.",
        "approved": "You now have access. Ask your question.",
        "text_only": "I can only read text messages.",
        "busy": "Too many messages. Try again in a minute.",
        "fresh": "New conversation started. Ask your question.",
        "needs_operator": "A user needs an operator",
    },
}


class _Chat(BaseModel):
    id: int
    type: str


class _Sender(BaseModel):
    first_name: str = ""
    last_name: str = ""
    username: str = ""
    language_code: str = ""


class _Message(BaseModel):
    text: str | None = None
    chat: _Chat
    sender: _Sender = Field(alias="from")


class _Update(BaseModel):
    update_id: int
    message: _Message | None = None


def split_message(text: str, limit: int = 4096) -> list[str]:
    """Telegram's limit is 4096 characters. Breaks at a line end where it can."""
    parts = []
    while len(text) > limit:
        line_end = text.rfind("\n", 0, limit + 1)
        cut = line_end if line_end > limit / 2 else limit
        parts.append(text[:cut])
        text = text[cut:].removeprefix("\n")
    return [*parts, text] if text else parts


@dataclass
class _Running:
    """A bot that is receiving messages."""

    task: asyncio.Task[None] | None = None
    stopped: bool = False
    error: str = ""
    queues: dict[int, asyncio.Task[None]] = field(default_factory=dict)
    """The last job of each chat, so one person's messages are answered in order."""


class Telegram:
    def __init__(
        self,
        db: Db,
        chat: Chat,
        *,
        api_url: str = "https://api.telegram.org",
        public_url: str = "",
        retry_seconds: float = 5,
        client: httpx.AsyncClient | None = None,
    ):
        """`public_url` is used for links in notifications."""
        self._db = db
        self._chat = chat
        self._api_url = api_url
        self._public_url = public_url
        self._retry_seconds = retry_seconds
        self._client = client or httpx.AsyncClient(timeout=40)
        self._running: dict[str, _Running] = {}
        self._message_limit = RateLimiter(20, 60)
        self._notice_limit = RateLimiter(2, 60 * 60)
        self._tasks: set[asyncio.Task[None]] = set()
        chat.on_needs_operator = lambda *about: self._in_background(self._notify(*about))

    def _in_background(self, work: Any) -> None:
        task = asyncio.create_task(work)
        # Python may forget a task that nothing refers to.
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def start_all(self) -> None:
        for bot in self._db.all("SELECT * FROM telegram_bots"):
            self._start(bot["assistant_id"])

    async def close(self) -> None:
        for assistant_id in list(self._running):
            self.stop(assistant_id)
        await self._client.aclose()

    def stop(self, assistant_id: str) -> None:
        if running := self._running.pop(assistant_id, None):
            running.stopped = True
            if running.task:
                running.task.cancel()

    def _bot(self, assistant_id: str) -> Row | None:
        return self._db.get("SELECT * FROM telegram_bots WHERE assistant_id = ?", assistant_id)

    def status(self, assistant_id: str) -> Row:
        """What the dashboard may see: everything except the token."""
        bot = self._bot(assistant_id)
        if not bot:
            return {"connected": False}
        running = self._running.get(assistant_id)
        return {
            "connected": True,
            "username": bot["username"],
            "access": bot["access"],
            "error": running.error if running else "",
            "users": self._db.all(
                """SELECT * FROM telegram_users WHERE assistant_id = ?
                   ORDER BY status = 'pending' DESC, created_at DESC""",
                assistant_id,
            ),
        }

    async def connect(self, assistant_id: str, token: str) -> None:
        if not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]{30,}", token):
            raise TelegramError("telegram_token")
        owner = self._db.get("SELECT * FROM telegram_bots WHERE token = ?", token)
        if owner and owner["assistant_id"] != assistant_id:
            raise TelegramError("telegram_in_use")
        me = await self._call(token, "getMe")
        # A webhook means that another program already answers for this bot.
        if (await self._call(token, "getWebhookInfo"))["url"]:
            raise TelegramError("telegram_in_use")

        self.disconnect(assistant_id)
        self._db.insert("telegram_bots", {"assistant_id": assistant_id, "token": token, "username": me["username"]})
        self._start(assistant_id)

    def disconnect(self, assistant_id: str) -> None:
        """Keeps the list of people, so reconnecting doesn't lose who was approved."""
        self.stop(assistant_id)
        self._db.run("DELETE FROM telegram_bots WHERE assistant_id = ?", assistant_id)

    async def set_user(self, user: Row, status: str | None, notify: bool | None) -> None:
        status = status or user["status"]
        notify = status == "approved" and (bool(user["notify"]) if notify is None else notify)
        self._db.update("telegram_users", user["id"], {"status": status, "notify": int(notify)})
        bot = self._bot(user["assistant_id"])
        if bot and status == "approved" and user["status"] != "approved":
            # The approval stands even if this message can't be delivered.
            with contextlib.suppress(TelegramError):
                await self._send(bot["token"], user["chat_id"], TEXT[user["lang"]]["approved"])

    async def deliver(self, conversation_id: str, text: str) -> None:
        """Sends an operator's reply, if the conversation came from Telegram."""
        user = self._db.get("SELECT * FROM telegram_users WHERE conversation_id = ?", conversation_id)
        if not user:
            return
        bot = self._bot(user["assistant_id"])
        if not bot:
            raise TelegramError("telegram_not_connected")
        await self._send(bot["token"], user["chat_id"], text)

    async def _notify(self, assistant: Row, conversation: Row, question: str) -> None:
        bot = self._bot(assistant["id"])
        if not bot:
            return
        users = self._db.all(
            "SELECT * FROM telegram_users WHERE assistant_id = ? AND notify = 1 AND status = 'approved'",
            assistant["id"],
        )
        for user in users:
            lines = [
                f"{assistant['name']}: {TEXT[user['lang']]['needs_operator']}",
                f"{conversation['visitor']}: {question}",
            ]
            if self._public_url:
                lines.append(urljoin(self._public_url, f"/conversations/{conversation['id']}"))
            try:
                await self._send(bot["token"], user["chat_id"], "\n".join(lines))
            except TelegramError as error:
                log.error("Telegram notification was not delivered: %s", error.code)

    async def _call(self, token: str, method: str, **body: Any) -> Any:
        try:
            response = await self._client.post(f"{self._api_url}/bot{token}/{method}", json=body)
            answer = response.json()
        except (httpx.HTTPError, ValueError):
            # Without the original error: it can contain the address, and the address contains the token.
            raise TelegramError("telegram_network") from None
        if isinstance(answer, dict) and answer.get("ok") is True:
            return answer.get("result")
        codes = {401: "telegram_token", 404: "telegram_token", 409: "telegram_in_use", 403: "telegram_blocked"}
        raise TelegramError(codes.get(response.status_code, "telegram_network"))

    async def _send(self, token: str, chat_id: int, text: str) -> None:
        for part in split_message(text):
            await self._call(token, "sendMessage", chat_id=chat_id, text=part)

    def _start(self, assistant_id: str) -> None:
        self.stop(assistant_id)
        if bot := self._bot(assistant_id):
            running = self._running[assistant_id] = _Running()
            running.task = asyncio.create_task(self._poll(bot, running))

    async def _poll(self, bot: Row, running: _Running) -> None:
        offset = 0
        while True:
            try:
                updates = await self._call(
                    bot["token"], "getUpdates", offset=offset, timeout=25, allowed_updates=["message"]
                )
                running.error = ""
                for update in updates:
                    offset = max(offset, update["update_id"] + 1)
                    try:
                        message = _Update.model_validate(update).message
                    except ValidationError:
                        continue
                    # Private chats only: in a group, everyone would see the answers.
                    if message and message.chat.type == "private":
                        self._enqueue(bot, running, message)
            except Exception as error:
                code = error.code if isinstance(error, TelegramError) else "telegram_network"
                if code != running.error:
                    log.error("Telegram bot stopped receiving messages: %s", code)
                running.error = code
                # A revoked token won't start working again.
                if code == "telegram_token":
                    return
                await asyncio.sleep(self._retry_seconds)

    def _enqueue(self, bot: Row, running: _Running, message: _Message) -> None:
        chat_id = message.chat.id
        previous = running.queues.get(chat_id)

        async def job() -> None:
            if previous:
                await asyncio.wait([previous])
            try:
                await self._handle(bot["assistant_id"], bot["token"], message, running)
            except TelegramError as error:
                log.error("Telegram message failed: %s", error.code)
            except Exception:
                log.exception("Telegram message failed")

        def forget(done: asyncio.Task[None]) -> None:
            if running.queues.get(chat_id) is done:
                del running.queues[chat_id]

        task = running.queues[chat_id] = asyncio.create_task(job())
        task.add_done_callback(forget)

    def _user(self, assistant: Row, message: _Message) -> Row:
        user_id = f"{assistant['id']}:{message.chat.id}"
        sender = message.sender
        code = sender.language_code[:2]
        profile = {
            "name": f"{sender.first_name} {sender.last_name}".strip()[:100],
            "username": sender.username,
            "lang": code if code in TEXT else assistant["default_lang"],
        }
        if self._db.get("SELECT 1 FROM telegram_users WHERE id = ?", user_id):
            self._db.update("telegram_users", user_id, profile)
        else:
            own = {"id": user_id, "assistant_id": assistant["id"], "chat_id": message.chat.id, "created_at": now()}
            self._db.insert("telegram_users", {**profile, **own})
        user = self._db.get("SELECT * FROM telegram_users WHERE id = ?", user_id)
        assert user
        return user

    async def _handle(self, assistant_id: str, token: str, message: _Message, running: _Running) -> None:
        assistant = self._db.get("SELECT * FROM assistants WHERE id = ?", assistant_id)
        bot = self._bot(assistant_id)
        if not assistant or not bot or running.stopped:
            return
        user = self._user(assistant, message)
        texts = TEXT[user["lang"]]

        async def say(text: str) -> None:
            await self._send(token, user["chat_id"], text)

        if user["status"] == "blocked":
            return
        if user["status"] == "pending" and bot["access"] != "open":
            if self._notice_limit.allow(user["id"]):
                await say(texts["pending"])
            return
        if not self._message_limit.allow(user["id"]):
            if self._notice_limit.allow(f"busy:{user['id']}"):
                await say(texts["busy"])
            return
        text = (message.text or "").strip()
        if not text:
            return await say(texts["text_only"])
        if re.match(r"/start\b", text):
            return await say(assistant["welcome"] or texts["welcome"])
        if re.match(r"/new\b", text):
            self._db.update("telegram_users", user["id"], {"conversation_id": None})
            return await say(texts["fresh"])

        async with _repeating(lambda: self._call(token, "sendChatAction", chat_id=user["chat_id"], action="typing")):
            received = await self._chat.receive(
                assistant,
                Incoming(
                    text,
                    user["lang"],
                    conversation_id=user["conversation_id"],
                    visitor=user["name"] or user["username"],
                    page=f"https://t.me/{user['username']}" if user["username"] else "",
                    on_start=lambda new: self._db.update("telegram_users", user["id"], {"conversation_id": new}),
                ),
            )
            # An operator's reply was already sent by deliver().
            for reply in received.messages:
                if reply["role"] == "assistant":
                    await say(reply["content"])


@contextlib.asynccontextmanager
async def _repeating(action: Callable[[], Awaitable[Any]]) -> AsyncIterator[None]:
    """Telegram shows "typing" for five seconds at a time."""

    async def repeat() -> None:
        while True:
            with contextlib.suppress(TelegramError):
                await action()
            await asyncio.sleep(4.5)

    task = asyncio.create_task(repeat())
    try:
        yield
    finally:
        task.cancel()
