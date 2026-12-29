import { randomUUID } from "node:crypto";
import { getConnInfo } from "@hono/node-server/conninfo";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Responder } from "./ai.ts";
import { RateLimiter, type Auth } from "./auth.ts";
import {
  now,
  type Assistant,
  type Conversation,
  type Db,
  type Knowledge,
  type Lead,
  type Message,
} from "./db.ts";
import { fetchPage, IngestError, textFromFile } from "./ingest.ts";
import type { KnowledgeIndex } from "./rag.ts";

export const KNOWLEDGE_LIMIT = 5_000_000;
const HISTORY_LENGTH = 20;
const COOKIE = "session";

const langSchema = z.enum(["uz", "ru", "en"]);
const text = (max: number) => z.string().trim().max(max);

const assistantSchema = z.object({
  name: text(80).min(1),
  description: text(20_000),
  instructions: text(20_000),
  welcome: text(500),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  default_lang: langSchema,
  allowed_origins: text(2000),
  leads_enabled: z.boolean(),
  onboarded: z.boolean(),
});

const knowledgeSchema = z.object({
  kind: z.enum(["text", "qa"]),
  title: text(300),
  content: text(1_000_000),
  priority: z.number().int().min(1).max(5),
  status: z.enum(["draft", "published"]),
});

const messageSchema = z.object({
  key: z.string().max(100),
  conversationId: z.uuid().optional(),
  text: text(4000).min(1),
  lang: langSchema,
  page: z.string().max(2000).default(""),
  context: z.record(z.string(), z.unknown()).optional(),
});

const leadSchema = z.object({
  key: z.string().max(100),
  conversationId: z.uuid().optional(),
  name: text(200).default(""),
  contact: text(200).default(""),
  request: text(2000).default(""),
});

function fail(status: 400 | 401 | 403 | 404 | 413 | 429, code: string): never {
  throw new HTTPException(status, { message: code });
}

async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (!parsed.success) fail(400, "invalid_input");
  return parsed.data;
}

/** Stores booleans as 0/1, which is what SQLite accepts. */
const toRow = (input: Record<string, string | number | boolean>) =>
  Object.fromEntries(
    Object.entries(input).map(([k, v]) => [k, typeof v === "boolean" ? Number(v) : v]),
  );

/** Quotes a CSV cell and stops spreadsheets from running it as a formula. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function originAllowed(allowed: string, origin: string | undefined): boolean {
  const list = allowed.split(/[\s,]+/).filter(Boolean);
  if (!list.length) return true;
  if (!origin) return false;
  return list.some((entry) => {
    try {
      const { host } = new URL(origin);
      return entry.includes("://") ? new URL(entry).origin === origin : host === entry;
    } catch {
      return false;
    }
  });
}

interface Options {
  db: Db;
  index: KnowledgeIndex;
  responder: Responder;
  auth: Auth;
  secureCookie?: boolean;
  trustProxy?: boolean;
}

export function createApp({ db, index, responder, auth, secureCookie, trustProxy }: Options) {
  const app = new Hono();
  const loginLimit = new RateLimiter(10, 10 * 60_000);
  const chatLimit = new RateLimiter(20, 60_000);
  const leadLimit = new RateLimiter(5, 10 * 60_000);

  const clientIp = (c: Context) => {
    if (trustProxy) {
      // The last entry is the one our own proxy added.
      const forwarded = c.req.header("x-forwarded-for")?.split(",").pop()?.trim();
      if (forwarded) return forwarded;
    }
    try {
      return getConnInfo(c).remote.address ?? "unknown";
    } catch {
      return "unknown";
    }
  };

  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    if (error instanceof IngestError) return c.json({ error: error.message }, 400);
    console.error(error);
    return c.json({ error: "server_error" }, 500);
  });

  app.use("/api/*", bodyLimit({ maxSize: 12_000_000, onError: () => fail(413, "too_large") }));

  // ---------------------------------------------------------------- Widget

  // The widget runs on other sites. It uses no cookies, so any origin may call
  // it; originAllowed() applies each assistant's own list.
  app.use("/api/widget/*", cors({ origin: "*", maxAge: 86400 }));

  const assistantForKey = (c: Context, key: string): Assistant => {
    const assistant = db.get<Assistant>("SELECT * FROM assistants WHERE public_key = ?", key);
    if (!assistant) fail(404, "unknown_key");
    // A browser leaves Origin out of a same-origin GET.
    const origin = c.req.header("origin") ?? new URL(c.req.url).origin;
    if (!originAllowed(assistant.allowed_origins, origin)) fail(403, "origin_not_allowed");
    return assistant;
  };

  /** The conversation id is a random UUID that only the visitor's browser holds. */
  const visitorConversation = (assistant: Assistant, id: string) =>
    db.get<Conversation>(
      "SELECT * FROM conversations WHERE id = ? AND assistant_id = ?",
      id,
      assistant.id,
    );

  const forVisitor = (m: Message) => ({ id: m.id, role: m.role, content: m.content });

  app.get("/api/widget/config", (c) => {
    const a = assistantForKey(c, c.req.query("key") ?? "");
    return c.json({
      name: a.name,
      welcome: a.welcome,
      color: a.color,
      lang: a.default_lang,
      leads: Boolean(a.leads_enabled),
    });
  });

  app.get("/api/widget/conversations/:id", (c) => {
    const assistant = assistantForKey(c, c.req.query("key") ?? "");
    const conversation = visitorConversation(assistant, c.req.param("id"));
    if (!conversation) fail(404, "not_found");
    const messages = db.all<Message>(
      "SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id",
      conversation.id,
      Number(c.req.query("after")) || 0,
    );
    return c.json({ messages: messages.map(forVisitor) });
  });

  app.post("/api/widget/messages", async (c) => {
    const input = await body(c, messageSchema);
    const assistant = assistantForKey(c, input.key);
    if (!chatLimit.allow(clientIp(c))) fail(429, "too_many_requests");
    const pageContext = input.context ? JSON.stringify(input.context) : undefined;
    if (pageContext && pageContext.length > 20_000) fail(413, "context_too_large");

    let conversation = input.conversationId
      ? visitorConversation(assistant, input.conversationId)
      : undefined;
    if (!conversation) {
      const id = randomUUID();
      db.insert("conversations", {
        id,
        assistant_id: assistant.id,
        visitor: `#${id.slice(0, 4).toUpperCase()}`,
        lang: input.lang,
        page_url: /^https?:\/\//i.test(input.page) ? input.page : "",
        created_at: now(),
        updated_at: now(),
      });
      conversation = visitorConversation(assistant, id)!;
    }
    const { id } = conversation;

    const history = db
      .all<Message>(
        "SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?",
        id,
        HISTORY_LENGTH,
      )
      .reverse();
    const question = db.addMessage(id, "user", input.text);
    db.update("conversations", id, { unread: 1, updated_at: now(), lang: input.lang });

    // While an operator has the conversation, the AI stays out of it.
    if (conversation.mode === "ai") {
      const answer = await responder.answer({
        assistant,
        text: input.text,
        lang: input.lang,
        history,
        pageContext,
      });
      // An operator may have taken over while the answer was being written.
      const current = visitorConversation(assistant, id);
      if (current?.mode === "ai") {
        db.addMessage(id, "assistant", answer.text, {
          answered: answer.answered,
          sources: answer.sources,
        });
        db.update("conversations", id, {
          updated_at: now(),
          needs_operator: Number(answer.needsOperator || Boolean(current.needs_operator)),
        });
      }
    }

    const messages = db.all<Message>(
      "SELECT * FROM messages WHERE conversation_id = ? AND id >= ? ORDER BY id",
      id,
      question.id,
    );
    return c.json({ conversationId: id, messages: messages.map(forVisitor) });
  });

  app.post("/api/widget/leads", async (c) => {
    const input = await body(c, leadSchema);
    const assistant = assistantForKey(c, input.key);
    if (!assistant.leads_enabled) fail(403, "leads_disabled");
    if (!leadLimit.allow(clientIp(c))) fail(429, "too_many_requests");
    if (!input.name && !input.contact && !input.request) fail(400, "invalid_input");
    const conversation =
      input.conversationId && visitorConversation(assistant, input.conversationId);
    db.insert("leads", {
      id: randomUUID(),
      assistant_id: assistant.id,
      conversation_id: conversation ? conversation.id : null,
      name: input.name,
      contact: input.contact,
      request: input.request,
      status: input.contact && input.request ? "new" : "incomplete",
      created_at: now(),
    });
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------- Dashboard

  app.post("/api/login", async (c) => {
    if (!loginLimit.allow(clientIp(c))) fail(429, "too_many_requests");
    const token = auth.login((await body(c, z.object({ password: z.string().max(500) }))).password);
    if (!token) fail(401, "wrong_password");
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      sameSite: "Strict",
      secure: secureCookie,
      path: "/",
      maxAge: 7 * 24 * 60 * 60,
    });
    return c.json({ ok: true });
  });

  app.post("/api/logout", (c) => {
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  const admin = new Hono();
  admin.use(async (c, next) => {
    if (!auth.valid(getCookie(c, COOKIE))) fail(401, "login_required");
    await next();
  });

  const one = <T>(table: string, id: string): T => {
    const row = db.get<T>(`SELECT * FROM ${table} WHERE id = ?`, id);
    if (!row) fail(404, "not_found");
    return row;
  };

  admin.get("/assistants", (c) =>
    c.json({
      live: responder.live,
      assistants: db.all<Assistant>("SELECT * FROM assistants ORDER BY created_at"),
    }),
  );

  admin.post("/assistants", async (c) =>
    c.json(db.createAssistant(await body(c, assistantSchema.pick({ name: true })))),
  );

  admin.patch("/assistants/:id", async (c) => {
    const { id } = one<Assistant>("assistants", c.req.param("id"));
    db.update("assistants", id, toRow(await body(c, assistantSchema.partial())));
    return c.json(one<Assistant>("assistants", id));
  });

  admin.delete("/assistants/:id", (c) => {
    const { id } = one<Assistant>("assistants", c.req.param("id"));
    db.run("DELETE FROM assistants WHERE id = ?", id);
    index.invalidate(id);
    return c.json({ ok: true });
  });

  admin.get("/assistants/:id/overview", (c) => {
    const { id } = one<Assistant>("assistants", c.req.param("id"));
    const days = [7, 30, 90].includes(Number(c.req.query("days"))) ? Number(c.req.query("days")) : 30;
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    start.setUTCDate(start.getUTCDate() - days + 1);
    const since = start.toISOString();

    const count = (query: string, ...params: string[]) =>
      db.get<{ n: number }>(query, id, ...params)!.n;
    const answers = `SELECT COUNT(*) n FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE c.assistant_id = ? AND m.role = 'assistant' AND m.created_at >= ?`;
    const perDay = new Map(
      db
        .all<{ day: string; n: number }>(
          `SELECT substr(created_at, 1, 10) day, COUNT(*) n FROM conversations
           WHERE assistant_id = ? AND created_at >= ? GROUP BY day`,
          id,
          since,
        )
        .map((row) => [row.day, row.n]),
    );
    return c.json({
      conversations: count(
        "SELECT COUNT(*) n FROM conversations WHERE assistant_id = ? AND created_at >= ?",
        since,
      ),
      replies: count(answers, since),
      answered: count(`${answers} AND m.answered = 1`, since),
      waiting: count(
        "SELECT COUNT(*) n FROM conversations WHERE assistant_id = ? AND needs_operator = 1",
      ),
      newLeads: count("SELECT COUNT(*) n FROM leads WHERE assistant_id = ? AND status = 'new'"),
      daily: Array.from({ length: days }, (_, i) => {
        const day = new Date(start);
        day.setUTCDate(day.getUTCDate() + i);
        const date = day.toISOString().slice(0, 10);
        return { date, count: perDay.get(date) ?? 0 };
      }),
      // The question that came right before each "not found" reply.
      unanswered: db.all(
        `SELECT q.id, q.content question, q.conversation_id, q.created_at FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         JOIN messages q ON q.id = (SELECT MAX(id) FROM messages
           WHERE conversation_id = m.conversation_id AND id < m.id AND role = 'user')
         WHERE c.assistant_id = ? AND m.answered = 0 AND m.created_at >= ?
         ORDER BY m.id DESC LIMIT 8`,
        id,
        since,
      ),
    });
  });

  admin.post("/assistants/:id/test", async (c) => {
    const assistant = one<Assistant>("assistants", c.req.param("id"));
    const input = await body(
      c,
      z.object({
        text: text(4000).min(1),
        lang: langSchema,
        history: z
          .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(20_000) }))
          .max(HISTORY_LENGTH),
      }),
    );
    return c.json(await responder.answer({ assistant, ...input }));
  });

  // Conversations

  admin.get("/assistants/:id/conversations", (c) =>
    c.json(
      db.all(
        `SELECT c.*, (SELECT content FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) last_message
         FROM conversations c WHERE assistant_id = ? ORDER BY updated_at DESC LIMIT 500`,
        c.req.param("id"),
      ),
    ),
  );

  admin.post("/assistants/:id/conversations/read", (c) => {
    db.run("UPDATE conversations SET unread = 0 WHERE assistant_id = ?", c.req.param("id"));
    return c.json({ ok: true });
  });

  admin.get("/conversations/:id/messages", (c) => {
    const { id } = one<Conversation>("conversations", c.req.param("id"));
    db.update("conversations", id, { unread: 0 });
    return c.json(
      db
        .all<Message>("SELECT * FROM messages WHERE conversation_id = ? ORDER BY id", id)
        .map((m) => ({ ...m, sources: JSON.parse(m.sources) as string[] })),
    );
  });

  admin.patch("/conversations/:id", async (c) => {
    const { id } = one<Conversation>("conversations", c.req.param("id"));
    const { mode } = await body(c, z.object({ mode: z.enum(["ai", "operator"]) }));
    db.update("conversations", id, { mode, needs_operator: 0 });
    return c.json(one<Conversation>("conversations", id));
  });

  admin.post("/conversations/:id/reply", async (c) => {
    const { id } = one<Conversation>("conversations", c.req.param("id"));
    const input = await body(c, z.object({ text: text(4000).min(1) }));
    db.addMessage(id, "operator", input.text);
    db.update("conversations", id, { mode: "operator", needs_operator: 0, updated_at: now() });
    return c.json({ ok: true });
  });

  // Requests

  const leads = (id: string) =>
    db.all<Lead>("SELECT * FROM leads WHERE assistant_id = ? ORDER BY created_at DESC", id);

  admin.get("/assistants/:id/leads", (c) => c.json(leads(c.req.param("id"))));

  admin.get("/assistants/:id/leads.csv", (c) => {
    const columns = ["created_at", "status", "name", "contact", "request"] as const;
    const rows = leads(c.req.param("id")).map((l) => columns.map((k) => csvCell(l[k])).join(","));
    c.header("content-type", "text/csv; charset=utf-8");
    c.header("content-disposition", 'attachment; filename="requests.csv"');
    // The BOM makes Excel read Cyrillic correctly.
    return c.body(`\ufeff${[columns.join(","), ...rows].join("\r\n")}`);
  });

  admin.patch("/leads/:id", async (c) => {
    const { id } = one<Lead>("leads", c.req.param("id"));
    db.update(
      "leads",
      id,
      await body(c, z.object({ status: z.enum(["new", "reviewed", "incomplete"]) })),
    );
    return c.json(one<Lead>("leads", id));
  });

  // Knowledge

  const checkSpace = (assistantId: string, adding: number, replacing?: string) => {
    const { n } = db.get<{ n: number }>(
      "SELECT COALESCE(SUM(LENGTH(content)), 0) n FROM knowledge WHERE assistant_id = ? AND id != ?",
      assistantId,
      replacing ?? "",
    )!;
    if (n + adding > KNOWLEDGE_LIMIT) fail(413, "knowledge_full");
  };

  const addKnowledge = (
    assistantId: string,
    entry: Pick<Knowledge, "kind" | "title" | "content" | "priority" | "status"> & {
      source?: string;
    },
  ) => {
    one<Assistant>("assistants", assistantId);
    checkSpace(assistantId, entry.content.length);
    const id = randomUUID();
    db.insert("knowledge", { ...entry, id, assistant_id: assistantId, updated_at: now() });
    index.invalidate(assistantId);
    return one<Knowledge>("knowledge", id);
  };

  admin.get("/assistants/:id/knowledge", (c) =>
    c.json({
      limit: KNOWLEDGE_LIMIT,
      entries: db.all(
        `SELECT id, kind, title, source, priority, status, updated_at, LENGTH(content) size,
           substr(content, 1, 200) preview
         FROM knowledge WHERE assistant_id = ? ORDER BY updated_at DESC`,
        c.req.param("id"),
      ),
    }),
  );

  admin.post("/assistants/:id/knowledge", async (c) =>
    c.json(addKnowledge(c.req.param("id"), await body(c, knowledgeSchema))),
  );

  admin.post("/assistants/:id/knowledge/file", async (c) => {
    const file = (await c.req.parseBody()).file;
    if (!(file instanceof File)) fail(400, "invalid_input");
    const content = await textFromFile(file.name, Buffer.from(await file.arrayBuffer()));
    return c.json(
      addKnowledge(c.req.param("id"), {
        kind: "file",
        title: file.name.replace(/\.[^.]+$/, ""),
        source: file.name,
        content,
        priority: 1,
        status: "published",
      }),
    );
  });

  admin.post("/assistants/:id/knowledge/site", async (c) => {
    const { url } = await body(c, z.object({ url: text(2000).min(1) }));
    return c.json(
      addKnowledge(c.req.param("id"), {
        kind: "site",
        title: url,
        source: url,
        content: await fetchPage(url),
        priority: 1,
        status: "published",
      }),
    );
  });

  admin.get("/knowledge/:id", (c) => c.json(one<Knowledge>("knowledge", c.req.param("id"))));

  admin.patch("/knowledge/:id", async (c) => {
    const entry = one<Knowledge>("knowledge", c.req.param("id"));
    const input = await body(c, knowledgeSchema.omit({ kind: true }).partial());
    if (input.content !== undefined) {
      checkSpace(entry.assistant_id, input.content.length, entry.id);
    }
    db.update("knowledge", entry.id, { ...toRow(input), updated_at: now() });
    index.invalidate(entry.assistant_id);
    return c.json(one<Knowledge>("knowledge", entry.id));
  });

  admin.delete("/knowledge/:id", (c) => {
    const entry = one<Knowledge>("knowledge", c.req.param("id"));
    db.run("DELETE FROM knowledge WHERE id = ?", entry.id);
    index.invalidate(entry.assistant_id);
    return c.json({ ok: true });
  });

  app.route("/api/admin", admin);
  app.all("/api/*", () => fail(404, "not_found"));
  return app;
}
