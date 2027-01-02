"""The SQLite database. One file holds everything, and only the server's own thread uses it."""

import json
import sqlite3
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

KNOWLEDGE_LIMIT = 5_000_000
"""Characters of knowledge that one assistant may hold."""

Row = dict[str, Any]

SCHEMA = """
CREATE TABLE IF NOT EXISTS assistants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '', instructions TEXT NOT NULL DEFAULT '',
  welcome TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '#0a0a0a',
  default_lang TEXT NOT NULL DEFAULT 'uz', allowed_origins TEXT NOT NULL DEFAULT '',
  leads_enabled INTEGER NOT NULL DEFAULT 0, onboarded INTEGER NOT NULL DEFAULT 0,
  is_sample INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS knowledge (
  id TEXT PRIMARY KEY,
  assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '', priority INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft', updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS knowledge_assistant ON knowledge(assistant_id);
CREATE TABLE IF NOT EXISTS vectors (
  knowledge_id TEXT NOT NULL REFERENCES knowledge(id) ON DELETE CASCADE,
  hash TEXT NOT NULL, model TEXT NOT NULL, vector BLOB NOT NULL,
  PRIMARY KEY (knowledge_id, hash)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  visitor TEXT NOT NULL, lang TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'ai',
  needs_operator INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 1,
  page_url TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_assistant ON conversations(assistant_id, updated_at);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content TEXT NOT NULL, answered INTEGER,
  sources TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  name TEXT NOT NULL, contact TEXT NOT NULL, request TEXT NOT NULL,
  status TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS leads_assistant ON leads(assistant_id, created_at);
CREATE TABLE IF NOT EXISTS telegram_bots (
  assistant_id TEXT PRIMARY KEY REFERENCES assistants(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE, username TEXT NOT NULL,
  access TEXT NOT NULL DEFAULT 'approval'
);
CREATE TABLE IF NOT EXISTS telegram_users (
  id TEXT PRIMARY KEY,
  assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  chat_id INTEGER NOT NULL, name TEXT NOT NULL, username TEXT NOT NULL,
  lang TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  notify INTEGER NOT NULL DEFAULT 0,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS telegram_users_conversation ON telegram_users(conversation_id);
CREATE TABLE IF NOT EXISTS cfo_apps (
  assistant_id TEXT PRIMARY KEY REFERENCES assistants(id) ON DELETE CASCADE,
  synced_at TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS cfo_articles (
  knowledge_id TEXT PRIMARY KEY REFERENCES knowledge(id) ON DELETE CASCADE,
  article_id TEXT NOT NULL, lang TEXT NOT NULL, summary TEXT NOT NULL, section TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cfo_articles_article ON cfo_articles(article_id);
CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, login TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
  role TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS staff_projects (
  staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  PRIMARY KEY (staff_id, assistant_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS test_questions (
  id TEXT PRIMARY KEY,
  assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  question TEXT NOT NULL, expected TEXT NOT NULL DEFAULT '', known INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS test_questions_assistant ON test_questions(assistant_id);
CREATE TABLE IF NOT EXISTS test_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  total INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0, passed INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL, finished_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS test_runs_assistant ON test_runs(assistant_id, id);
CREATE TABLE IF NOT EXISTS test_results (
  run_id INTEGER NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES test_questions(id) ON DELETE CASCADE,
  status TEXT NOT NULL, code TEXT NOT NULL, note TEXT NOT NULL,
  answer TEXT NOT NULL, sources TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (question_id, run_id)
) WITHOUT ROWID;
"""


def iso(moment: datetime) -> str:
    """For example 2026-09-30T08:15:00.000Z, which sorts by time and is what browsers write too."""
    return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def now() -> str:
    return iso(datetime.now(UTC))


def new_id() -> str:
    return str(uuid.uuid4())


class Db:
    def __init__(self, folder: Path | None):
        """Without a folder the database is in memory, for tests."""
        if folder:
            folder.mkdir(parents=True, exist_ok=True)
        # Without an isolation level Python starts no transactions of its own.
        self.sql = sqlite3.connect(folder / "chatbot.db" if folder else ":memory:", isolation_level=None)
        self.sql.row_factory = lambda cursor, row: {
            column[0]: value for column, value in zip(cursor.description, row, strict=True)
        }
        self.sql.execute("PRAGMA foreign_keys = ON")
        self.sql.execute("PRAGMA journal_mode = WAL")
        self.sql.executescript(SCHEMA)

    def all(self, query: str, *params: Any) -> list[Row]:
        return self.sql.execute(query, params).fetchall()

    def get(self, query: str, *params: Any) -> Row | None:
        return self.sql.execute(query, params).fetchone()

    def run(self, query: str, *params: Any) -> int:
        return self.sql.execute(query, params).lastrowid or 0

    def close(self) -> None:
        self.sql.close()

    @contextmanager
    def transaction(self) -> Iterator[None]:
        """All of it or nothing. There must be no `await` inside."""
        self.sql.execute("BEGIN")
        try:
            yield
        except BaseException:
            self.sql.execute("ROLLBACK")
            raise
        self.sql.execute("COMMIT")

    # Table and column names come from our own code, never from a request.

    def insert(self, table: str, row: Row) -> int:
        places = ", ".join("?" * len(row))
        return self.run(f"INSERT INTO {table} ({', '.join(row)}) VALUES ({places})", *row.values())

    def update(self, table: str, row_id: str, row: Row) -> None:
        if row:
            changes = ", ".join(f"{column} = ?" for column in row)
            self.run(f"UPDATE {table} SET {changes} WHERE id = ?", *row.values(), row_id)

    def create_assistant(self, **values: Any) -> Row:
        row = {"public_key": f"pk_{uuid.uuid4().hex}", "created_at": now(), **values, "id": new_id()}
        self.insert("assistants", row)
        created = self.get("SELECT * FROM assistants WHERE id = ?", row["id"])
        assert created
        return created

    def add_message(
        self,
        conversation_id: str,
        role: str,
        content: str,
        *,
        answered: bool | None = None,
        sources: list[str] | None = None,
        at: str | None = None,
    ) -> int:
        return self.insert(
            "messages",
            {
                "conversation_id": conversation_id,
                "role": role,
                "content": content,
                "answered": None if answered is None else int(answered),
                "sources": json.dumps(sources or [], ensure_ascii=False),
                "created_at": at or now(),
            },
        )
