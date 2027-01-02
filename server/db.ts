import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Characters of knowledge that one assistant may hold. */
export const KNOWLEDGE_LIMIT = 5_000_000;

export type Lang = "uz" | "ru" | "en";
export type KnowledgeKind = "text" | "file" | "qa" | "site";

export interface Assistant {
  id: string;
  name: string;
  public_key: string;
  description: string;
  instructions: string;
  welcome: string;
  color: string;
  default_lang: Lang;
  allowed_origins: string;
  leads_enabled: number;
  onboarded: number;
  is_sample: number;
  created_at: string;
}

export interface Knowledge {
  id: string;
  assistant_id: string;
  kind: KnowledgeKind;
  title: string;
  content: string;
  source: string;
  priority: number;
  status: "draft" | "published";
  updated_at: string;
}

export interface Conversation {
  id: string;
  assistant_id: string;
  visitor: string;
  lang: Lang;
  mode: "ai" | "operator";
  needs_operator: number;
  unread: number;
  page_url: string;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: number;
  conversation_id: string;
  role: "user" | "assistant" | "operator";
  content: string;
  answered: number | null;
  sources: string;
  created_at: string;
}

export interface Lead {
  id: string;
  assistant_id: string;
  conversation_id: string | null;
  name: string;
  contact: string;
  request: string;
  status: "new" | "reviewed" | "incomplete";
  created_at: string;
}

export interface TelegramBot {
  assistant_id: string;
  token: string;
  username: string;
  access: "approval" | "open";
}

export interface TelegramUser {
  id: string;
  assistant_id: string;
  chat_id: number;
  name: string;
  username: string;
  lang: Lang;
  status: "pending" | "approved" | "blocked";
  /** Gets a message when a conversation needs an operator. */
  notify: number;
  conversation_id: string | null;
  created_at: string;
}

/** Someone who signs in to the dashboard with a login of their own. */
export interface Staff {
  id: string;
  name: string;
  login: string;
  /** "salt:hash" */
  password: string;
  /** An operator answers conversations. A manager can change everything in the project as well. */
  role: "operator" | "manager";
  created_at: string;
}

/** A question to check an assistant with. */
export interface TestQuestion {
  id: string;
  assistant_id: string;
  question: string;
  /** What the right answer says. May be empty. */
  expected: string;
  /** 0 if the documents don't cover it, and the assistant has to say so. */
  known: number;
  created_at: string;
}

export interface TestRun {
  id: number;
  assistant_id: string;
  total: number;
  done: number;
  passed: number;
  started_at: string;
  /** Empty while it runs. */
  finished_at: string;
}

export interface TestResult {
  run_id: number;
  question_id: string;
  status: "passed" | "failed" | "unchecked";
  /** Why, when it is one of the fixed reasons (see server/evals.ts). */
  code: string;
  /** Why, in the words of the AI that compared the answers. */
  note: string;
  answer: string;
  sources: string;
}

const SCHEMA = `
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
`;

type Value = string | number | null | Uint8Array;

export class Db {
  readonly sql: DatabaseSync;

  /** Pass ":memory:" for tests. */
  constructor(dir: string) {
    if (dir !== ":memory:") mkdirSync(dir, { recursive: true });
    this.sql = new DatabaseSync(dir === ":memory:" ? dir : join(dir, "chatbot.db"));
    this.sql.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    this.sql.exec(SCHEMA);
  }

  all<T>(query: string, ...params: Value[]): T[] {
    return this.sql.prepare(query).all(...params) as T[];
  }

  get<T>(query: string, ...params: Value[]): T | undefined {
    return this.sql.prepare(query).get(...params) as T | undefined;
  }

  run(query: string, ...params: Value[]) {
    return this.sql.prepare(query).run(...params);
  }

  /** All of it or nothing. */
  transaction(work: () => void) {
    this.sql.exec("BEGIN");
    try {
      work();
      this.sql.exec("COMMIT");
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  /** Column names come from our own code, never from a request. */
  insert(table: string, row: Record<string, Value>): number {
    const keys = Object.keys(row);
    const result = this.run(
      `INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
      ...Object.values(row),
    );
    return Number(result.lastInsertRowid);
  }

  update(table: string, id: string, row: Record<string, Value>) {
    const keys = Object.keys(row);
    if (!keys.length) return;
    this.run(
      `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`,
      ...Object.values(row),
      id,
    );
  }

  createAssistant(input: Partial<Assistant> & { name: string }): Assistant {
    const id = randomUUID();
    this.insert("assistants", {
      public_key: `pk_${randomUUID().replaceAll("-", "")}`,
      created_at: now(),
      ...input,
      id,
    });
    return this.get<Assistant>("SELECT * FROM assistants WHERE id = ?", id)!;
  }

  addMessage(
    conversationId: string,
    role: Message["role"],
    content: string,
    extra: { answered?: boolean; sources?: string[]; at?: string } = {},
  ): Message {
    const id = this.insert("messages", {
      conversation_id: conversationId,
      role,
      content,
      answered: extra.answered === undefined ? null : Number(extra.answered),
      sources: JSON.stringify(extra.sources ?? []),
      created_at: extra.at ?? now(),
    });
    return this.get<Message>("SELECT * FROM messages WHERE id = ?", id)!;
  }
}

export const now = () => new Date().toISOString();
