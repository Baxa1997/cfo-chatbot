"""What the tests share: a server in memory, and stand-ins for Claude, CFO.uz and Telegram."""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

import httpx

from cfo_chatbot.ai import Responder
from cfo_chatbot.api import Services, create_app
from cfo_chatbot.auth import Auth
from cfo_chatbot.cfo import Cfo
from cfo_chatbot.chat import Chat
from cfo_chatbot.db import Db
from cfo_chatbot.evals import Evals
from cfo_chatbot.sample import add_sample
from cfo_chatbot.search import KnowledgeIndex
from cfo_chatbot.telegram import Telegram

PASSWORD = "main password"


async def until(check: Callable[[], Any], seconds: float = 3) -> Any:
    """Waits for something that happens in the background."""
    for _ in range(int(seconds / 0.01)):
        if found := check():
            return found
        await asyncio.sleep(0.01)
    raise AssertionError("It didn't happen in time")


class Server:
    """The whole API without a network."""

    def __init__(self, services: Services):
        self.db = services.db
        self.auth = services.auth
        self.services = services
        self.app = create_app(services)
        self.owner = f"session={services.auth.session()}"

    async def call(self, method: str, path: str, json: Any = None, *, cookie: str = "", **more: Any) -> httpx.Response:
        headers = {"cookie": cookie, **more.pop("headers", {})}
        # A new client each time, because one would keep the cookies.
        transport = httpx.ASGITransport(self.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.request(method, f"/api{path}", json=json, headers=headers, **more)

    async def admin(self, method: str, path: str, json: Any = None) -> Any:
        """A request of the owner. Gives the answer itself."""
        return (await self.call(method, f"/admin{path}", json, cookie=self.owner)).json()


@asynccontextmanager
async def serve(
    *, claude: Any = None, sample: bool = False, cfo: "FakeCfo | None" = None, telegram: "FakeTelegram | None" = None
) -> AsyncIterator[Server]:
    db = Db(None)
    if sample:
        add_sample(db)
    index = KnowledgeIndex(db)
    responder = Responder(index, claude)
    chat = Chat(db, responder)
    cfo_client = httpx.AsyncClient(transport=httpx.MockTransport(cfo.answer if cfo else refuse))
    telegram_client = httpx.AsyncClient(transport=httpx.MockTransport(telegram.answer if telegram else refuse))
    services = Services(
        db=db,
        index=index,
        responder=responder,
        chat=chat,
        telegram=Telegram(db, chat, public_url="https://chat.example.com", retry_seconds=0.02, client=telegram_client),
        cfo=Cfo(db, index, apis=FakeCfo.url, knowledge_api=FakeCfo.url, client=cfo_client),
        evals=Evals(db, index, responder),
        auth=Auth(db, PASSWORD),
    )
    try:
        yield Server(services)
    finally:
        await services.telegram.close()
        await services.cfo.close()
        db.close()


def refuse(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError(f"A test must not call {request.url.host}")


# ----------------------------------------------------------------- Claude


def as_object(value: Any) -> Any:
    """Plain data in the form in which Claude's library gives it. The input of a tool stays a dict."""
    if isinstance(value, list):
        return [as_object(item) for item in value]
    if isinstance(value, dict):
        return SimpleNamespace(**{key: item if key == "input" else as_object(item) for key, item in value.items()})
    return value


def says(value: dict[str, Any]) -> dict[str, Any]:
    return {"stop_reason": "end_turn", "content": [{"type": "text", "text": json.dumps(value)}]}


class FakeClaude:
    """Gives what `respond` returns for a request, or the prepared responses one after another."""

    def __init__(self, *responses: dict[str, Any], respond: Callable[[dict[str, Any]], Any] | None = None):
        self.responses = list(responses)
        self.requests: list[dict[str, Any]] = []
        self._respond = respond
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self._create))

    async def _create(self, **request: Any) -> Any:
        # The list of messages grows later, so what was sent is kept as it was.
        self.requests.append({**request, "messages": list(request["messages"])})
        await asyncio.sleep(0)
        response = self._respond(request) if self._respond else self.responses.pop(0)
        if asyncio.iscoroutine(response):
            response = await response
        return as_object(response)


# -------------------------------------------------------------------- CFO


def article(number: int, title: str, text: str, **extra: Any) -> dict[str, Any]:
    return {
        "id": number, "parent": 2, "published": True, "children": [],
        "title_en": title, "summary_en": f"About: {title}", "content_en": f"<h1>{title}</h1><p>{text}</p>",
        "title_ru": f"{title} RU", "summary_ru": "", "content_ru": f"<p>{text} по-русски</p>",
        # Not translated yet.
        "title_uz": "", "summary_uz": None, "content_uz": "",
        **extra,
    }  # fmt: skip


class FakeCfo:
    """Imitates the two requests that the server makes to CFO.uz. All names and texts are made up."""

    url = "https://cfo.test"

    def __init__(self) -> None:
        self.knowledge = 200
        self.profile = 200
        self.asked: list[str] = []
        self.articles = [
            article(6, "Creating an invoice", "Open EDO, then Drafts, and press Create. Choose the buyer by its TIN."),
            article(
                7, "Uploading a bank statement", "Open Bank and cash, then the statement journal, and press Upload."
            ),
            article(17, "Unfinished draft", "A secret plan about zebras.", published=False),
        ]

    def answer(self, request: httpx.Request) -> httpx.Response:
        assert str(request.url).startswith(f"{self.url}/")
        if request.url.path == "/knowledge/nodes/tree/":
            section = {
                "id": 2, "published": True, "children": self.articles,
                "title_en": "Getting started", "title_ru": "Начало работы", "title_uz": "Boshlash",
            }  # fmt: skip
            return httpx.Response(self.knowledge, json={"count": 1, "results": [section]})
        if request.url.path == "/users/profile":
            authorization = request.headers.get("authorization", "")
            self.asked.append(authorization)
            if not authorization.startswith("Bearer good"):
                return httpx.Response(401, json={"detail": "no"})
            return httpx.Response(self.profile, json={"id": 5, "tin": "123456789", "name": "Example LLC"})
        return httpx.Response(404, json={})


# --------------------------------------------------------------- Telegram


class FakeTelegram:
    """Imitates the parts of the Bot API that the server uses."""

    token = f"1000:{'a' * 35}"

    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.webhook = ""
        self.revoked = False
        self.blocked_by = 0
        self._updates: list[dict[str, Any]] = []
        self._next_id = 1
        self._written = asyncio.Event()

    async def answer(self, request: httpx.Request) -> httpx.Response:
        _, bot, method = request.url.path.split("/")
        body = json.loads(request.content or b"{}")

        def ok(result: Any) -> httpx.Response:
            return httpx.Response(200, json={"ok": True, "result": result})

        if bot != f"bot{self.token}" or self.revoked:
            return httpx.Response(401, json={"ok": False})
        if method == "getMe":
            return ok({"id": 1000, "is_bot": True, "username": "cfo_test_bot"})
        if method == "getWebhookInfo":
            return ok({"url": self.webhook})
        if method == "sendMessage":
            if body["chat_id"] == self.blocked_by:
                return httpx.Response(403, json={"ok": False})
            self.sent.append(body)
            return ok({"message_id": 1})
        if method == "getUpdates":
            self._updates = [update for update in self._updates if update["update_id"] >= body["offset"]]
            if not self._updates:
                self._written.clear()
                try:
                    await asyncio.wait_for(self._written.wait(), 1)
                except TimeoutError:
                    return ok([])
                if self.revoked:
                    return httpx.Response(401, json={"ok": False})
            return ok(self._updates)
        return ok(True)

    def write(self, chat_id: int, text: str | None, *, kind: str = "private", lang: str = "en") -> None:
        sender = {"id": chat_id, "first_name": f"User {chat_id}", "language_code": lang}
        message = {"message_id": 1, "chat": {"id": chat_id, "type": kind}, "from": sender}
        if text is not None:
            message["text"] = text
        self._updates.append({"update_id": self._next_id, "message": message})
        self._next_id += 1
        self._written.set()

    def heard(self, chat_id: int) -> list[str]:
        return [message["text"] for message in self.sent if message["chat_id"] == chat_id]
