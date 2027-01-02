"""Lets the CFO.uz web app use an assistant as the backend of its own chat."""

import asyncio
import hashlib
import logging
import re
import time
from dataclasses import dataclass
from typing import Annotated, Any

import httpx
from pydantic import BaseModel, BeforeValidator, ValidationError

from .db import KNOWLEDGE_LIMIT, Db, Row, new_id, now
from .errors import CfoError
from .ingest import html_to_text
from .search import KnowledgeIndex

log = logging.getLogger(__name__)

APIS = ["https://api.cfo.uz", "https://api-main.cfo.uz", "https://api-demo.cfo.uz", "https://api-dev.cfo.uz"]
KNOWLEDGE_API = "https://api-main.cfo.uz"
LANGS = ("uz", "ru", "en")
SYNC_SECONDS = 60 * 60
TRUST_SECONDS = 10 * 60
TRUSTED_LIMIT = 5000
TIMEOUT = 20

_Text = Annotated[str, BeforeValidator(lambda value: value.strip() if isinstance(value, str) else value or "")]
_Id = Annotated[str, BeforeValidator(lambda value: str(value) if type(value) is int else value)]


class _Node(BaseModel):
    """A section or an article of the CFO Knowledge Base."""

    id: _Id
    published: bool = True
    title_uz: _Text = ""
    title_ru: _Text = ""
    title_en: _Text = ""
    summary_uz: _Text = ""
    summary_ru: _Text = ""
    summary_en: _Text = ""
    content_uz: _Text = ""
    content_ru: _Text = ""
    content_en: _Text = ""
    children: list["_Node"] | None = None


class _Tree(BaseModel):
    results: list[_Node]


class _Profile(BaseModel):
    id: _Id | None = None
    tin: _Id


@dataclass
class Article:
    """One article in one language."""

    article_id: str
    lang: str
    title: str
    summary: str
    section: str
    content: str

    @property
    def text(self) -> str:
        return f"{self.summary}\n\n{self.content}" if self.summary else self.content


def read_articles(tree: Any) -> list[Article]:
    """The first level holds sections; everything below it is an article. Drafts come along, and are left out here."""
    articles = []

    def read(node: _Node, section: _Node) -> None:
        for lang in LANGS if node.published else ():
            title = getattr(node, f"title_{lang}")
            content = html_to_text(getattr(node, f"content_{lang}"))
            if title and content:
                summary = html_to_text(getattr(node, f"summary_{lang}"))
                articles.append(Article(node.id, lang, title, summary, getattr(section, f"title_{lang}"), content))
        for child in node.children or ():
            read(child, section)

    for section in _Tree.model_validate(tree).results:
        for node in (section.children or ()) if section.published else ():
            read(node, section)
    return articles


class Cfo:
    def __init__(
        self,
        db: Db,
        index: KnowledgeIndex,
        *,
        apis: str = "",
        knowledge_api: str = "",
        client: httpx.AsyncClient | None = None,
    ):
        """`apis`: the CFO APIs a person's token may be checked with. It is never sent anywhere else."""
        self._db = db
        self._index = index
        self.apis = [api.rstrip("/") for api in re.split(r"[\s,]+", apis) if api] or APIS
        self._knowledge_api = (knowledge_api or KNOWLEDGE_API).rstrip("/")
        self._client = client or httpx.AsyncClient(timeout=TIMEOUT)
        self._trusted: dict[str, tuple[str, float]] = {}
        """People whose token was checked lately, and until when. In memory only, and by a hash of the token."""
        self._syncing: dict[str, asyncio.Task[None]] = {}
        self._timer: asyncio.Task[None] | None = None

    def start(self) -> None:
        """Staff edit the articles in CFO.uz, so the copies are renewed every hour."""

        async def every_hour() -> None:
            while True:
                for row in self._db.all("SELECT assistant_id FROM cfo_apps"):
                    self.sync(row["assistant_id"])
                await asyncio.sleep(SYNC_SECONDS)

        self._timer = asyncio.create_task(every_hour())

    async def close(self) -> None:
        for task in [self._timer, *self._syncing.values()]:
            if task:
                task.cancel()
        await self._client.aclose()

    def status(self, assistant_id: str) -> Row:
        app = self._db.get("SELECT synced_at, error FROM cfo_apps WHERE assistant_id = ?", assistant_id)
        if not app:
            return {"connected": False}
        count = self._db.get(
            """SELECT COUNT(DISTINCT a.article_id) n FROM cfo_articles a JOIN knowledge k ON k.id = a.knowledge_id
               WHERE k.assistant_id = ?""",
            assistant_id,
        )
        return {
            "connected": True,
            "syncedAt": app["synced_at"],
            "error": app["error"],
            "articles": count["n"] if count else 0,
            "apis": self.apis,
        }

    def connected(self, assistant_id: str) -> bool:
        return self._db.get("SELECT 1 FROM cfo_apps WHERE assistant_id = ?", assistant_id) is not None

    async def connect(self, assistant_id: str) -> None:
        self._db.run("INSERT OR IGNORE INTO cfo_apps (assistant_id) VALUES (?)", assistant_id)
        await self.sync(assistant_id)

    def disconnect(self, assistant_id: str) -> None:
        """Takes the copied articles away too. Everything else in the knowledge base stays."""
        self._db.run(
            "DELETE FROM knowledge WHERE assistant_id = ? AND id IN (SELECT knowledge_id FROM cfo_articles)",
            assistant_id,
        )
        self._db.run("DELETE FROM cfo_apps WHERE assistant_id = ?", assistant_id)
        self._index.invalidate(assistant_id)

    def sync(self, assistant_id: str) -> asyncio.Task[None]:
        """Copies the Knowledge Base. A failure is kept for the dashboard, and the earlier copies stay in use."""
        if running := self._syncing.get(assistant_id):
            return running
        task = self._syncing[assistant_id] = asyncio.create_task(self._sync(assistant_id))
        return task

    async def _sync(self, assistant_id: str) -> None:
        try:
            await self._copy(assistant_id)
            self._db.run("UPDATE cfo_apps SET synced_at = ?, error = '' WHERE assistant_id = ?", now(), assistant_id)
        except Exception as error:
            if not isinstance(error, CfoError):
                log.error("The CFO Knowledge Base could not be copied: %s: %s", type(error).__name__, error)
            code = error.code if isinstance(error, CfoError) else "cfo_knowledge"
            self._db.run("UPDATE cfo_apps SET error = ? WHERE assistant_id = ?", code, assistant_id)
        finally:
            del self._syncing[assistant_id]

    async def _copy(self, assistant_id: str) -> None:
        db = self._db
        # The same request that the app's own Knowledge Base page makes. It needs no login.
        response = await self._client.get(
            f"{self._knowledge_api}/knowledge/nodes/tree/?page=1&page_size=10&published=true",
            headers={"accept": "application/json"},
        )
        if response.status_code != 200:
            raise CfoError("cfo_knowledge")
        articles = await asyncio.to_thread(lambda: read_articles(response.json()))
        # More likely a fault on the other side than an emptied Knowledge Base.
        if not articles:
            raise CfoError("cfo_knowledge")
        # Disconnected, or deleted, while the articles were on their way.
        if not self.connected(assistant_id):
            return

        own = db.get(
            """SELECT COALESCE(SUM(LENGTH(content)), 0) n FROM knowledge
               WHERE assistant_id = ? AND id NOT IN (SELECT knowledge_id FROM cfo_articles)""",
            assistant_id,
        )
        if (own["n"] if own else 0) + sum(len(article.text) for article in articles) > KNOWLEDGE_LIMIT:
            raise CfoError("knowledge_full")

        copies = {
            (row["article_id"], row["lang"]): row
            for row in db.all(
                """SELECT k.id, k.title, k.content, a.article_id, a.lang FROM knowledge k
                   JOIN cfo_articles a ON a.knowledge_id = k.id WHERE k.assistant_id = ?""",
                assistant_id,
            )
        }
        changed = False
        with db.transaction():
            for article in articles:
                copy = copies.pop((article.article_id, article.lang), None)
                row = {"title": article.title, "content": article.text, "updated_at": now()}
                knowledge_id = copy["id"] if copy else new_id()
                if not copy:
                    more = {"kind": "site", "source": self._knowledge_api, "status": "published"}
                    db.insert("knowledge", {"id": knowledge_id, "assistant_id": assistant_id, **row, **more})
                    changed = True
                elif (copy["title"], copy["content"]) != (row["title"], row["content"]):
                    # Priority and status stay as they were set in the dashboard.
                    db.update("knowledge", knowledge_id, row)
                    changed = True
                db.run(
                    """INSERT OR REPLACE INTO cfo_articles (knowledge_id, article_id, lang, summary, section)
                       VALUES (?, ?, ?, ?, ?)""",
                    knowledge_id, article.article_id, article.lang, article.summary, article.section,
                )  # fmt: skip
            # What is left is no longer in the Knowledge Base.
            for copy in copies.values():
                db.run("DELETE FROM knowledge WHERE id = ?", copy["id"])
                changed = True
        if changed:
            self._index.invalidate(assistant_id)

    def articles(self, knowledge_ids: list[str], lang: str, limit: int = 4) -> list[Row]:
        """The articles that knowledge entries were copied from, named in the person's language."""
        found: dict[str, Row] = {}
        for knowledge_id in knowledge_ids:
            article = self._db.get(
                """SELECT a.article_id id, k.title, a.summary, a.section FROM cfo_articles source
                   JOIN knowledge own ON own.id = source.knowledge_id
                   JOIN cfo_articles a ON a.article_id = source.article_id
                   JOIN knowledge k ON k.id = a.knowledge_id AND k.assistant_id = own.assistant_id
                   WHERE source.knowledge_id = ? ORDER BY a.lang = ? DESC, a.lang = source.lang DESC LIMIT 1""",
                knowledge_id,
                lang,
            )
            if article:
                found.setdefault(article["id"], article)
        return list(found.values())[:limit]

    def known(self, token: str, api: str) -> bool:
        """Whether check() can answer without asking the CFO API."""
        return self._trusted.get(_hash(token, api), ("", 0.0))[1] > time.monotonic()

    async def check(self, token: str, api: str) -> str | None:
        """Asks the CFO API whose token it is. None if it isn't accepted; an error if the API can't be asked."""
        if api not in self.apis:
            raise CfoError("cfo_api")
        key = _hash(token, api)
        if self.known(token, api):
            return self._trusted[key][0]

        # A redirect isn't followed, so the token goes nowhere else.
        response = await self._client.get(
            f"{api}/users/profile", headers={"authorization": f"Bearer {token}", "accept": "application/json"}
        )
        if response.status_code in (401, 403):
            return None
        if response.status_code != 200:
            raise RuntimeError(f"The CFO API answered {response.status_code}")
        try:
            profile = _Profile.model_validate_json(response.content)
        except ValidationError:
            return None

        # Only to count a person's questions. Access tokens change every few minutes, a person doesn't.
        person = _hash(api, profile.id or "", profile.tin)
        if len(self._trusted) >= TRUSTED_LIMIT:
            self._trusted.clear()
        self._trusted[key] = (person, time.monotonic() + TRUST_SECONDS)
        return person


def _hash(*parts: str) -> str:
    return hashlib.sha256(" ".join(parts).encode()).hexdigest()


# A run of five digits or more: a TIN, a PINFL, a card, a phone number, an amount.
_LONG_NUMBER = re.compile(r"\d(?:[\s.,-]?\d){4,}")


def mask_numbers(text: str) -> str:
    """The app promises its users that long numbers are taken out before a question goes to the AI."""
    return _LONG_NUMBER.sub("[number]", text)


def shorten(text: str, limit: int = 700) -> str:
    """Cuts at the end of a line or a sentence where it can. The app's chat shows 700 characters at most."""
    if len(text) <= limit:
        return text
    part = text[: limit - 1]
    sentence = re.search(r"[.!?](?=\s[^.!?]*\Z)", part)
    end = max(part.rfind("\n"), sentence.end() if sentence else 0)
    return part[:end].strip() if end > limit / 2 else f"{part.strip()}…"
