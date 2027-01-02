import { randomUUID } from "node:crypto";
import { getConnInfo } from "@hono/node-server/conninfo";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Responder } from "./ai.ts";
import { hashPassword, RateLimiter, type Auth, type User } from "./auth.ts";
import { CfoError, maskNumbers, shorten, type Cfo } from "./cfo.ts";
import type { Chat } from "./chat.ts";
import {
  KNOWLEDGE_LIMIT,
  now,
  type Assistant,
  type Conversation,
  type Db,
  type Knowledge,
  type Lead,
  type Message,
  type Staff,
  type TelegramUser,
  type TestQuestion,
} from "./db.ts";
import { QUESTION_LIMIT, type Evals } from "./evals.ts";
import { fetchPage, IngestError, textFromFile } from "./ingest.ts";
import type { KnowledgeIndex } from "./rag.ts";
import { TelegramError, type Telegram } from "./telegram.ts";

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

/** What the chat of the CFO.uz web app sends (src/modules/AIGuide/helpers/ai.ts there). */
const guideSchema = z.object({
  v: z.literal(1),
  question: text(1000).min(1),
  lang: langSchema,
  api: z.string().max(200),
  page: z.string().max(500).default(""),
  conversation: z.uuid().optional(),
  tasks: z
    .array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,60}$/), title: text(300), about: text(1000) }))
    .max(20)
    .default([]),
});

const leadSchema = z.object({
  key: z.string().max(100),
  conversationId: z.uuid().optional(),
  name: text(200).default(""),
  contact: text(200).default(""),
  request: text(2000).default(""),
});

const passwordSchema = z.string().min(10).max(200);

const staffSchema = z.object({
  name: text(80).min(1),
  login: text(100).toLowerCase().regex(/^[a-z0-9._@+-]{3,}$/),
  password: passwordSchema,
  role: z.enum(["operator", "manager"]),
  projects: z.array(z.string().max(100)).max(1000),
});

const questionSchema = z.object({
  question: text(1000).min(1),
  expected: text(2000).default(""),
  known: z.boolean().default(true),
});

/** What an operator may use in a project: sections of /assistants/:id. The rest is for its managers. */
const OPERATOR_SECTIONS = new Set(["overview", "conversations", "leads", "leads.csv"]);

/** What belongs to a project but has an address of its own, and who may use it. */
const PARTS = new Map<string, { table: string; role: Staff["role"] }>([
  ["conversations", { table: "conversations", role: "operator" }],
  ["leads", { table: "leads", role: "operator" }],
  ["knowledge", { table: "knowledge", role: "manager" }],
  ["telegram-users", { table: "telegram_users", role: "manager" }],
  ["tests", { table: "test_questions", role: "manager" }],
]);

function fail(status: 400 | 401 | 403 | 404 | 413 | 429 | 502 | 503, code: string): never {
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
  chat: Chat;
  telegram: Telegram;
  cfo: Cfo;
  evals: Evals;
  auth: Auth;
  secureCookie?: boolean;
  trustProxy?: boolean;
}

export function createApp({
  db, index, responder, chat, telegram, cfo, evals, auth, secureCookie, trustProxy,
}: Options) {
  const app = new Hono();
  const loginLimit = new RateLimiter(10, 10 * 60_000);
  // A whole office may sign in from one address.
  const addressLimit = new RateLimiter(50, 10 * 60_000);
  const chatLimit = new RateLimiter(20, 60_000);
  const leadLimit = new RateLimiter(5, 10 * 60_000);
  const guideLimit = new RateLimiter(30, 10 * 60_000);
  const tokenLimit = new RateLimiter(30, 60_000);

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
    if (error instanceof IngestError || error instanceof TelegramError || error instanceof CfoError) return c.json({ error: error.message }, 400);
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

  // The conversation id is a random UUID that only the visitor's browser holds.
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
    const conversation = chat.find(assistant, c.req.param("id"));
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

    const { conversationId, messages } = await chat.receive(assistant, {
      conversationId: input.conversationId,
      text: input.text,
      lang: input.lang,
      page: /^https?:\/\//i.test(input.page) ? input.page : "",
      pageContext,
    });
    return c.json({ conversationId, messages: messages.map(forVisitor) });
  });

  app.post("/api/widget/leads", async (c) => {
    const input = await body(c, leadSchema);
    const assistant = assistantForKey(c, input.key);
    if (!assistant.leads_enabled) fail(403, "leads_disabled");
    if (!leadLimit.allow(clientIp(c))) fail(429, "too_many_requests");
    if (!input.name && !input.contact && !input.request) fail(400, "invalid_input");
    const conversation =
      input.conversationId && chat.find(assistant, input.conversationId);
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

  // ------------------------------------------- The chat of the CFO.uz web app

  // The app has a chat of its own, so it uses this instead of the widget. Its users are signed in:
  // a question comes with the person's CFO token, which is checked with the CFO API and not kept.
  app.use("/api/guide/*", cors({ origin: "*", maxAge: 86400 }));

  const operatorState = ({ mode, needs_operator }: Conversation) =>
    mode === "operator" ? "active" : needs_operator ? "waiting" : "none";

  app.post("/api/guide/chat", async (c) => {
    const input = await body(c, guideSchema);
    const assistant = assistantForKey(c, c.req.query("key") ?? "");
    // The app takes a 503 to mean that there is no assistant, and stops asking until it is loaded again.
    if (!cfo.connected(assistant.id)) fail(503, "not_connected");

    const token = /^bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
    if (!token) fail(401, "login_required");
    const api = input.api.replace(/\/+$/, "");
    if (!cfo.known(token, api) && !tokenLimit.allow(clientIp(c))) fail(429, "too_many_requests");
    const person = await cfo.check(token, api).catch((error) => {
      if (error instanceof CfoError) throw error;
      console.error("The CFO API could not check a token:", error);
      fail(502, "cfo_unreachable");
    });
    if (!person) fail(401, "login_required");
    if (!guideLimit.allow(person)) fail(429, "too_many_requests");

    const { conversationId, answer } = await chat.receive(assistant, {
      conversationId: input.conversation,
      text: maskNumbers(input.question),
      lang: input.lang,
      page: input.page,
      pageContext: input.page && JSON.stringify({ address: input.page }),
      tasks: input.tasks,
    });
    return c.json({
      covered: answer?.answered ?? false,
      answer: shorten(answer?.text ?? ""),
      articles: answer ? cfo.articles(answer.sourceIds, input.lang) : [],
      tour: answer?.task ?? null,
      conversation: conversationId,
      operator: operatorState(chat.find(assistant, conversationId)!),
    });
  });

  // For an operator's replies, and for the whole conversation after a reload. Like in the widget,
  // the id is enough: it is a random UUID that only the visitor's browser holds.
  app.get("/api/guide/chat", (c) => {
    const assistant = assistantForKey(c, c.req.query("key") ?? "");
    const conversation = chat.find(assistant, c.req.query("conversation") ?? "");
    if (!conversation) fail(404, "not_found");
    const messages = db.all<Message>(
      "SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id",
      conversation.id,
      Number(c.req.query("after")) || 0,
    );
    return c.json({
      operator: operatorState(conversation),
      messages: messages.map((m) => ({
        id: m.id,
        from: m.role,
        text: m.role === "assistant" ? shorten(m.content) : m.content,
      })),
    });
  });

  // ------------------------------------------------------------- Dashboard

  const startSession = (c: Context, token: string) =>
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      sameSite: "Strict",
      secure: secureCookie,
      path: "/",
      maxAge: 7 * 24 * 60 * 60,
    });

  app.post("/api/login", async (c) => {
    const ip = clientIp(c);
    if (!addressLimit.allow(ip)) fail(429, "too_many_requests");
    const { login, password } = await body(
      c,
      z.object({ login: text(100).toLowerCase().default(""), password: z.string().max(500) }),
    );
    if (!loginLimit.allow(`${ip} ${login}`)) fail(429, "too_many_requests");
    const token = await auth.login(login, password);
    if (!token) fail(401, login ? "wrong_login" : "wrong_password");
    startSession(c, token);
    return c.json({ ok: true });
  });

  app.post("/api/logout", (c) => {
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  const projectsOf = (staffId: string) =>
    db
      .all<{ id: string }>("SELECT assistant_id id FROM staff_projects WHERE staff_id = ?", staffId)
      .map((project) => project.id);

  /**
   * Whether a member of staff may make this request. Everything that isn't let through here is for the owner,
   * so a new address is closed to staff until it is added. A project they have no part in looks as if it
   * didn't exist.
   */
  const checkAccess = (user: User, method: string, path: string) => {
    const [kind, id, section] = path.split("/").slice(3); // After "/api/admin/".
    if (kind === "me") return;
    if (kind === "assistants" && !id) return method === "GET" ? undefined : fail(403, "forbidden");

    const part = PARTS.get(kind);
    if (kind !== "assistants" && !part) fail(403, "forbidden");
    const project = part
      ? db.get<{ id: string }>(`SELECT assistant_id id FROM ${part.table} WHERE id = ?`, id ?? "")?.id
      : id;
    if (!project || !projectsOf(user.id).includes(project)) fail(404, "not_found");

    if (!part && !section && method === "DELETE") fail(403, "forbidden");
    const needs = part ? part.role : OPERATOR_SECTIONS.has(section) ? "operator" : "manager";
    if (needs === "manager" && user.role !== "manager") fail(403, "forbidden");
  };

  const admin = new Hono<{ Variables: { user: User } }>();
  admin.use(async (c, next) => {
    const user = auth.user(getCookie(c, COOKIE));
    if (!user) fail(401, "login_required");
    if (user.role !== "owner") checkAccess(user, c.req.method, c.req.path);
    c.set("user", user);
    await next();
  });

  const one = <T>(table: string, id: string): T => {
    const row = db.get<T>(`SELECT * FROM ${table} WHERE id = ?`, id);
    if (!row) fail(404, "not_found");
    return row;
  };

  admin.get("/assistants", (c) => {
    const user = c.get("user");
    const assistants = db.all<Assistant>("SELECT * FROM assistants ORDER BY created_at");
    const own = user.role === "owner" ? undefined : projectsOf(user.id);
    return c.json({
      live: responder.live,
      user: { name: user.name, role: user.role },
      assistants: own ? assistants.filter(({ id }) => own.includes(id)) : assistants,
    });
  });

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
    telegram.stop(id);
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
    // Sent first, so a reply that didn't arrive isn't shown as sent.
    await telegram.deliver(id, input.text);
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
      search: index.status(c.req.param("id")),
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

  // Telegram

  admin.get("/assistants/:id/telegram", (c) => c.json(telegram.status(c.req.param("id"))));

  admin.post("/assistants/:id/telegram", async (c) => {
    const { id } = one<Assistant>("assistants", c.req.param("id"));
    await telegram.connect(id, (await body(c, z.object({ token: text(200) }))).token);
    return c.json(telegram.status(id));
  });

  admin.patch("/assistants/:id/telegram", async (c) => {
    const { access } = await body(c, z.object({ access: z.enum(["approval", "open"]) }));
    const id = c.req.param("id");
    db.run("UPDATE telegram_bots SET access = ? WHERE assistant_id = ?", access, id);
    return c.json(telegram.status(id));
  });

  admin.delete("/assistants/:id/telegram", (c) => {
    telegram.disconnect(c.req.param("id"));
    return c.json({ ok: true });
  });

  admin.patch("/telegram-users/:id", async (c) => {
    const user = one<TelegramUser>("telegram_users", c.req.param("id"));
    const change = z.object({
      status: z.enum(["approved", "blocked"]).optional(),
      notify: z.boolean().optional(),
    });
    await telegram.setUser(user, await body(c, change));
    return c.json({ ok: true });
  });

  // The CFO.uz web app

  admin.get("/assistants/:id/cfo", (c) => c.json(cfo.status(c.req.param("id"))));

  // Connects, or copies the Knowledge Base again if it is connected already.
  admin.post("/assistants/:id/cfo", async (c) => {
    const { id } = one<Assistant>("assistants", c.req.param("id"));
    await cfo.connect(id);
    return c.json(cfo.status(id));
  });

  admin.delete("/assistants/:id/cfo", (c) => {
    cfo.disconnect(c.req.param("id"));
    return c.json({ ok: true });
  });

  // Test questions

  admin.get("/assistants/:id/tests", (c) => c.json(evals.status(c.req.param("id"))));

  admin.post("/assistants/:id/tests", async (c) => {
    const { id } = one<Assistant>("assistants", c.req.param("id"));
    const { questions } = await body(
      c,
      z.object({ questions: z.array(questionSchema).min(1).max(QUESTION_LIMIT) }),
    );
    if (!evals.add(id, questions)) fail(400, "too_many_questions");
    return c.json(evals.status(id));
  });

  admin.post("/assistants/:id/tests/run", async (c) => {
    const assistant = one<Assistant>("assistants", c.req.param("id"));
    const { lang } = await body(c, z.object({ lang: langSchema }));
    // Goes on in the background: with many questions it takes minutes.
    void evals.start(assistant, { lang, appHelp: cfo.connected(assistant.id) });
    return c.json(evals.status(assistant.id));
  });

  admin.patch("/tests/:id", async (c) => {
    const { id } = one<TestQuestion>("test_questions", c.req.param("id"));
    evals.change(id, await body(c, questionSchema));
    return c.json({ ok: true });
  });

  admin.delete("/tests/:id", (c) => {
    db.run("DELETE FROM test_questions WHERE id = ?", one<TestQuestion>("test_questions", c.req.param("id")).id);
    return c.json({ ok: true });
  });

  // Staff

  const staffList = () =>
    db
      .all<Staff>("SELECT * FROM staff ORDER BY created_at")
      .map(({ password: _, ...person }) => ({ ...person, projects: projectsOf(person.id) }));

  const saveStaff = async (
    id: string,
    { projects, password, ...person }: Partial<z.infer<typeof staffSchema>>,
    save: (row: Record<string, string>) => void,
  ) => {
    const row = { ...person, ...(password && { password: await hashPassword(password) }) };
    const taken = db.get<Staff>("SELECT * FROM staff WHERE login = ? AND id != ?", person.login ?? "", id);
    if (taken) fail(400, "login_taken");
    db.transaction(() => {
      save(row);
      if (!projects) return;
      db.run("DELETE FROM staff_projects WHERE staff_id = ?", id);
      for (const project of new Set(projects)) {
        // One that was deleted in the meantime is left out.
        db.run("INSERT INTO staff_projects SELECT ?, id FROM assistants WHERE id = ?", id, project);
      }
    });
  };

  admin.get("/staff", (c) => c.json(staffList()));

  admin.post("/staff", async (c) => {
    const id = randomUUID();
    await saveStaff(id, await body(c, staffSchema), (row) =>
      db.insert("staff", { ...row, id, created_at: now() }),
    );
    return c.json(staffList());
  });

  admin.patch("/staff/:id", async (c) => {
    const { id } = one<Staff>("staff", c.req.param("id"));
    await saveStaff(id, await body(c, staffSchema.partial()), (row) => db.update("staff", id, row));
    return c.json(staffList());
  });

  admin.delete("/staff/:id", (c) => {
    db.run("DELETE FROM staff WHERE id = ?", one<Staff>("staff", c.req.param("id")).id);
    return c.json(staffList());
  });

  admin.post("/me/password", async (c) => {
    const user = c.get("user");
    // The owner's is set on the server.
    if (user.role === "owner") fail(403, "forbidden");
    if (!loginLimit.allow(`password ${user.id}`)) fail(429, "too_many_requests");
    const input = await body(c, z.object({ current: z.string().max(500), password: passwordSchema }));
    const token = await auth.changePassword(user.id, input.current, input.password);
    if (!token) fail(400, "wrong_password");
    startSession(c, token);
    return c.json({ ok: true });
  });

  app.route("/api/admin", admin);
  app.all("/api/*", () => fail(404, "not_found"));
  return app;
}
