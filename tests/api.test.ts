import type Anthropic from "@anthropic-ai/sdk";
import { beforeEach, expect, test, vi } from "vitest";
import { Responder } from "../server/ai.ts";
import { createApp, csvCell, originAllowed } from "../server/app.ts";
import { Auth } from "../server/auth.ts";
import { Cfo } from "../server/cfo.ts";
import { Chat } from "../server/chat.ts";
import { Db, type Assistant } from "../server/db.ts";
import { Evals } from "../server/evals.ts";
import { KnowledgeIndex } from "../server/rag.ts";
import { seedSample } from "../server/seed.ts";
import { Telegram } from "../server/telegram.ts";

vi.stubEnv("ANTHROPIC_API_KEY", "");
vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "");
vi.stubEnv("ANTHROPIC_PROFILE", "");

let db: Db;
let app: ReturnType<typeof createApp>;
let cookie: string;
let assistant: Assistant;

async function start(client?: Anthropic) {
  db = new Db(":memory:");
  seedSample(db);
  const index = new KnowledgeIndex(db);
  const responder = new Responder(index, client);
  const chat = new Chat(db, responder);
  const telegram = new Telegram(db, chat);
  app = createApp({
    db, index, responder, chat, telegram, cfo: new Cfo(db, index),
    evals: new Evals(db, index, responder), auth: new Auth(db, "secret"),
  });
  const login = await call("POST", "/api/login", { password: "secret" });
  cookie = login.headers.get("set-cookie")!.split(";")[0];
  assistant = db.get<Assistant>("SELECT * FROM assistants")!;
}

const call = (method: string, path: string, json?: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
const admin = (method: string, path: string, json?: unknown) =>
  call(method, `/api/admin${path}`, json, { cookie });
const ask = async (text: string, extra = {}) =>
  (await call("POST", "/api/widget/messages", { key: "pk_demo", lang: "en", text, ...extra })).json();

beforeEach(() => start());

test("the dashboard needs a login", async () => {
  expect((await call("GET", "/api/admin/assistants")).status).toBe(401);
  expect((await call("GET", "/api/admin/assistants", undefined, { cookie: "session=9999999999999.x" })).status).toBe(401);
  expect((await call("POST", "/api/login", { password: "wrong" })).status).toBe(401);
  expect((await admin("GET", "/assistants")).status).toBe(200);
});

test("demo mode answers from the knowledge base and hands over what it can't find", async () => {
  const found = await ask("marketing budget");
  expect(found.messages[1].content).toContain("Marketing: 620 mln UZS");
  const missing = await ask("weather forecast tomorrow", { conversationId: found.conversationId });
  expect(missing.conversationId).toBe(found.conversationId);
  expect(missing.messages[1].content).toContain("operator");
  const list = await (await admin("GET", `/assistants/${assistant.id}/conversations`)).json();
  expect(list[0]).toMatchObject({ id: found.conversationId, needs_operator: 1, unread: 1 });
});

test("an operator can take over, reply and hand back", async () => {
  const { conversationId } = await ask("hello there");
  await admin("POST", `/conversations/${conversationId}/reply`, { text: "Hi, this is Aziz" });
  const next = await ask("marketing budget", { conversationId });
  expect(next.messages).toHaveLength(1);
  const poll = await (await call("GET", `/api/widget/conversations/${conversationId}?key=pk_demo`)).json();
  expect(poll.messages.some((m: { role: string }) => m.role === "operator")).toBe(true);
  await admin("PATCH", `/conversations/${conversationId}`, { mode: "ai" });
  expect((await ask("marketing budget", { conversationId })).messages).toHaveLength(2);
});

test("one project cannot read another project's conversation", async () => {
  const { conversationId } = await ask("marketing budget");
  const other = await (await admin("POST", "/assistants", { name: "Other" })).json();
  const response = await call("GET", `/api/widget/conversations/${conversationId}?key=${other.public_key}`);
  expect(response.status).toBe(404);
});

test("drafts are not used until they are published", async () => {
  const entry = await (
    await admin("POST", `/assistants/${assistant.id}/knowledge`, {
      kind: "text", title: "Leasing", content: "Leasing payment is 77 mln", priority: 1, status: "draft",
    })
  ).json();
  expect((await ask("leasing payment")).messages[1].content).not.toContain("77");
  await admin("PATCH", `/knowledge/${entry.id}`, { status: "published" });
  expect((await ask("leasing payment")).messages[1].content).toContain("77");
  await admin("DELETE", `/knowledge/${entry.id}`);
  expect((await ask("leasing payment")).messages[1].content).not.toContain("77");
});

test("files are uploaded into the knowledge base", async () => {
  const form = new FormData();
  form.set("file", new File(["Oy,Ijara\nMay,15 mln"], "ijara.csv"));
  const response = await app.request(`/api/admin/assistants/${assistant.id}/knowledge/file`, {
    method: "POST", headers: { cookie }, body: form,
  });
  expect(await response.json()).toMatchObject({ kind: "file", content: "Oy: May | Ijara: 15 mln" });
});

test("allowed sites are enforced", async () => {
  await admin("PATCH", `/assistants/${assistant.id}`, { allowed_origins: "cfo.example.com" });
  const config = (origin: string) => call("GET", "/api/widget/config?key=pk_demo", undefined, { origin });
  expect((await config("https://cfo.example.com")).status).toBe(200);
  expect((await config("https://evil.example.com")).status).toBe(403);
  expect(originAllowed("https://a.com, b.com:8080", "http://b.com:8080")).toBe(true);
  expect(originAllowed("https://a.com", "http://a.com")).toBe(false);
});

test("requests are collected only when switched on, and flagged when incomplete", async () => {
  const send = (extra: object) => call("POST", "/api/widget/leads", { key: "pk_demo", ...extra });
  await send({ name: "A", request: "Call me" });
  expect(db.get("SELECT status FROM leads WHERE name = 'A'")).toEqual({ status: "incomplete" });
  await admin("PATCH", `/assistants/${assistant.id}`, { leads_enabled: false });
  expect((await send({ name: "B", contact: "1", request: "x" })).status).toBe(403);
  expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
});

test("chat is rate limited", async () => {
  for (let i = 0; i < 20; i++) await ask("marketing budget");
  expect((await ask("marketing budget")).error).toBe("too_many_requests");
});

test("the overview adds up", async () => {
  const o = await (await admin("GET", `/assistants/${assistant.id}/overview?days=30`)).json();
  expect(o.daily).toHaveLength(30);
  expect(o.answered).toBeLessThan(o.replies);
  expect(o.unanswered.length).toBeGreaterThan(0);
});

function fakeClaude(...responses: object[]) {
  const create = vi.fn();
  for (const r of responses) create.mockResolvedValueOnce(r);
  return { create, client: { beta: { messages: { create } } } as unknown as Anthropic };
}
const reply = (value: object) => ({
  stop_reason: "end_turn",
  content: [{ type: "text", text: JSON.stringify(value) }],
});

test("Claude can search again, and its sources are recorded", async () => {
  const { client, create } = fakeClaude();
  await start(client);
  const budget = db.get<{ id: string }>("SELECT id FROM knowledge WHERE title LIKE 'Budget%'")!;
  create
    .mockResolvedValueOnce({
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id: "t1", name: "search_knowledge", input: { query: "marketing budget" } }],
    })
    .mockResolvedValueOnce(
      reply({ reply: "84% used.", answered: true, needs_operator: false, source_ids: [budget.id, "made-up"] }),
    );
  const { conversationId, messages } = await ask("реклама", { context: { openInvoice: 42 } });
  expect(messages[1].content).toBe("84% used.");
  const sent = create.mock.calls[1][0].messages;
  expect(sent.at(-3).content).toContain('"openInvoice":42');
  expect(sent.at(-1).content[0]).toMatchObject({ tool_use_id: "t1", is_error: false });
  expect(sent.at(-1).content[0].content).toContain("Marketing: 620 mln UZS");
  const saved = await (await admin("GET", `/conversations/${conversationId}/messages`)).json();
  expect(saved[1].sources).toEqual(["Budget 2026 by department"]);
});

test.each([
  { stop_reason: "refusal", content: [] },
  { stop_reason: "schema_enforcement_failed", content: [{ type: "text", text: "{" }] },
  { stop_reason: "end_turn", content: [{ type: "text", text: "not json" }] },
])("the user still gets a reply when Claude fails: $stop_reason", async (response) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await start(fakeClaude(response).client);
  expect((await ask("anything")).messages[1].content).toContain("operator");
});
