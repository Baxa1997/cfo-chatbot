import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Responder } from "../server/ai.ts";
import { createApp } from "../server/app.ts";
import { Auth } from "../server/auth.ts";
import { Cfo, maskNumbers, readArticles, shorten } from "../server/cfo.ts";
import { Chat } from "../server/chat.ts";
import { Db, type Assistant, type Message } from "../server/db.ts";
import { Evals } from "../server/evals.ts";
import { KnowledgeIndex } from "../server/rag.ts";
import { Telegram } from "../server/telegram.ts";
import { fakeCfo } from "./fake-cfo.ts";

for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE"]) vi.stubEnv(name, "");

const TASKS = [
  { id: "invoice-draft", title: "Create an invoice draft", about: "From the first click to Save." },
  { id: "add-employee", title: "Add an employee", about: "Fill in the form." },
];

let fake: Awaited<ReturnType<typeof fakeCfo>>;
let db: Db;
let cfo: Cfo;
let assistant: Assistant;
let app: ReturnType<typeof createApp>;
let admin: (method: string, path: string, body?: object) => Promise<any>;

function start(client?: Anthropic) {
  db = new Db(":memory:");
  assistant = db.createAssistant({ name: "CFO.uz" });
  const index = new KnowledgeIndex(db);
  const responder = new Responder(index, client);
  const chat = new Chat(db, responder);
  const auth = new Auth(db, "secret");
  cfo = new Cfo(db, index, { apis: fake.url, knowledgeApi: fake.url });
  app = createApp({ db, index, responder, chat, telegram: new Telegram(db, chat), cfo, evals: new Evals(db, index, responder), auth });
  admin = async (method, path, body) =>
    (await app.request(`/api/admin${path}`, {
      method,
      headers: { "content-type": "application/json", cookie: `session=${auth.session()}` },
      body: body && JSON.stringify(body),
    })).json();
}

const connect = () => admin("POST", `/assistants/${assistant.id}/cfo`);
const send = (body: object = {}, headers: Record<string, string> = {}) =>
  app.request(`/api/guide/chat?key=${assistant.public_key}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer good-1", ...headers },
    body: JSON.stringify({
      v: 1, lang: "en", api: fake.url, page: "/account/edo/drafts", tasks: TASKS, question: "creating an invoice", ...body,
    }),
  });
const ask = async (body?: object) => (await send(body)).json();
const read = async (conversation: string, after = 0) =>
  app.request(`/api/guide/chat?key=${assistant.public_key}&conversation=${conversation}&after=${after}`);

beforeEach(async () => {
  fake = await fakeCfo();
  start();
});
afterEach(() => fake.close());

test("connecting copies the published articles in every language they are written in", async () => {
  expect(await admin("GET", `/assistants/${assistant.id}/cfo`)).toEqual({ connected: false });
  expect(await connect()).toMatchObject({ connected: true, articles: 2, error: "", apis: [fake.url] });
  const titles = db.all<{ title: string }>("SELECT title FROM knowledge ORDER BY title").map((k) => k.title);
  expect(titles).toEqual([
    "Creating an invoice", "Creating an invoice RU", "Uploading a bank statement", "Uploading a bank statement RU",
  ]);
  expect(db.get("SELECT content FROM knowledge WHERE title = 'Creating an invoice'")).toMatchObject({
    content: "About: Creating an invoice\n\n# Creating an invoice\nOpen EDO, then Drafts, and press Create. Choose the buyer by its TIN.",
  });
});

test("copying again follows the changes and keeps what was set in the dashboard", async () => {
  await connect();
  const invoice = db.get<{ id: string }>("SELECT id FROM knowledge WHERE title = 'Creating an invoice'")!;
  await admin("PATCH", `/knowledge/${invoice.id}`, { priority: 4 });
  await admin("POST", `/assistants/${assistant.id}/knowledge`, { kind: "qa", title: "Own", content: "Own answer", priority: 1, status: "published" });
  fake.state.articles[0].content_en = "<p>Now it is under Outgoing.</p>";
  fake.state.articles.splice(1, 1);
  expect(await connect()).toMatchObject({ articles: 1 });
  expect(db.get("SELECT id, priority, content FROM knowledge WHERE title = 'Creating an invoice'")).toEqual({
    id: invoice.id, priority: 4, content: "About: Creating an invoice\n\nNow it is under Outgoing.",
  });
  await admin("DELETE", `/assistants/${assistant.id}/cfo`);
  expect(db.all("SELECT title FROM knowledge")).toEqual([{ title: "Own" }]);
});

test.each([["an error", 500, undefined], ["an empty list", 200, []]])(
  "the copies stay when the Knowledge Base gives %s", async (_, status, articles) => {
    await connect();
    fake.state.knowledge = status;
    if (articles) fake.state.articles = articles;
    expect(await connect()).toMatchObject({ connected: true, articles: 2, error: "cfo_knowledge" });
  },
);

test("a question is answered with the article in the person's language", async () => {
  await connect();
  const answer = await ask();
  expect(answer).toMatchObject({
    covered: true, tour: null, operator: "none",
    articles: [{ id: "6", title: "Creating an invoice", summary: "About: Creating an invoice", section: "Getting started" }],
  });
  // Found in one language, named in the other. Not in Uzbek, so the one that was used.
  expect((await ask({ lang: "ru" })).articles[0]).toMatchObject({ id: "6", title: "Creating an invoice RU", section: "Начало работы" });
  expect((await ask({ lang: "uz" })).articles[0]).toMatchObject({ id: "6", title: "Creating an invoice" });
  expect(db.get("SELECT page_url FROM conversations LIMIT 1")).toEqual({ page_url: "/account/edo/drafts" });
});

test("only a signed-in person of a connected app is answered", async () => {
  expect((await send()).status).toBe(503);
  await connect();
  expect((await send({}, { authorization: "" })).status).toBe(401);
  expect((await send({}, { authorization: "Bearer stolen" })).status).toBe(401);
  expect((await send({ api: "https://evil.example.com" })).status).toBe(400);
  expect(fake.state.asked).toEqual(["Bearer stolen"]);
  fake.state.profile = 500;
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect((await send()).status).toBe(502);
  expect(db.all("SELECT id FROM conversations")).toEqual([]);
  await admin("PATCH", `/assistants/${assistant.id}`, { allowed_origins: "app.cfo.uz" });
  expect((await send({}, { origin: "https://evil.example.com" })).status).toBe(403);
});

test("a token is checked once, and a person's questions are counted across tokens", async () => {
  await connect();
  for (let i = 0; i < 29; i++) expect((await send()).status).toBe(200);
  expect(fake.state.asked).toHaveLength(1);
  expect((await send({}, { authorization: "Bearer good-2" })).status).toBe(200);
  expect((await send({}, { authorization: "Bearer good-2" })).status).toBe(429);
});

test("an operator's reply reaches the app, and the AI stays out until it is handed back", async () => {
  await connect();
  const { conversation, covered, operator } = await ask({ question: "weather forecast" });
  expect({ covered, operator }).toEqual({ covered: false, operator: "waiting" });
  await admin("POST", `/conversations/${conversation}/reply`, { text: "Hi, this is Aziz" });
  expect(await ask({ conversation })).toMatchObject({ conversation, operator: "active", covered: false, answer: "" });

  const all = await (await read(conversation)).json();
  expect(all.operator).toBe("active");
  expect(all.messages.map((m: { from: string }) => m.from)).toEqual(["user", "assistant", "operator", "user"]);
  expect((await (await read(conversation, all.messages[1].id)).json()).messages[0]).toMatchObject({ text: "Hi, this is Aziz" });

  await admin("PATCH", `/conversations/${conversation}`, { mode: "ai" });
  expect(await ask({ conversation })).toMatchObject({ covered: true, operator: "none" });
  const other = await admin("POST", "/assistants", { name: "Other" });
  expect((await app.request(`/api/guide/chat?key=${other.public_key}&conversation=${conversation}`)).status).toBe(404);
});

test("Claude gets the walkthroughs and the page, but no long numbers, and can name a walkthrough", async () => {
  const create = vi.fn();
  start({ beta: { messages: { create } } } as unknown as Anthropic);
  await connect();
  const { id } = db.get<{ id: string }>("SELECT id FROM knowledge WHERE title = 'Creating an invoice'")!;
  const reply = (task_id: string) => ({
    stop_reason: "end_turn",
    content: [{ type: "text", text: JSON.stringify({
      reply: "Open Drafts.", answered: true, needs_operator: false, source_ids: [id, "made-up"], task_id,
    }) }],
  });
  create.mockResolvedValueOnce(reply("invoice-draft")).mockResolvedValueOnce(reply("none"));
  expect(await ask({ question: "invoice for TIN 301 234 567, form 2" })).toMatchObject({
    answer: "Open Drafts.", tour: "invoice-draft", articles: [{ id: "6" }],
  });
  const [{ messages, system, output_config }] = create.mock.calls[0];
  expect(messages.at(-1).content).toContain("invoice for TIN [number], form 2");
  expect(messages.at(-1).content).toContain("invoice-draft: Create an invoice draft.");
  expect(messages.at(-1).content).toContain('"address":"/account/edo/drafts"');
  expect(system[0].text).toContain("About this chat");
  expect(output_config.format.schema.properties.task_id.enum).toEqual(["none", "invoice-draft", "add-employee"]);
  expect(output_config.format.schema.required).toContain("task_id");
  expect(JSON.stringify(create.mock.calls)).not.toMatch(/good-1|123456789|Example LLC|301 234/);
  expect(db.get<Message>("SELECT content FROM messages")!.content).not.toContain("301");
  expect((await ask()).tour).toBeNull();
});

test("the browser of another site may ask with a token", async () => {
  const response = await app.request("/api/guide/chat", {
    method: "OPTIONS",
    headers: { origin: "http://localhost:3000", "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type" },
  });
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(response.headers.get("access-control-allow-headers")).toContain("authorization");
});

test("long numbers are masked and short ones stay", () => {
  expect(maskNumbers("PINFL 12345678901234, 10 000 000 so'm, 2026, 3 people")).toBe("PINFL [number], [number] so'm, 2026, 3 people");
});

test("long answers end with a whole sentence", () => {
  const text = `${"One sentence here. ".repeat(50)}`;
  expect(shorten("short")).toBe("short");
  expect(shorten(text)).toMatch(/sentence here\.$/);
  expect(shorten(text).length).toBeLessThanOrEqual(700);
  expect(shorten("x".repeat(900))).toHaveLength(700);
});

test("articles below other articles are read, and a hidden section isn't", () => {
  const node = { title_en: "A", content_en: "<p>a</p>" };
  const tree = (published: boolean) => ({
    results: [{ id: 1, published, title_en: "S", children: [{ id: 2, ...node, children: [{ id: "3", ...node }] }] }],
  });
  expect(readArticles(tree(true)).map((a) => a.articleId)).toEqual(["2", "3"]);
  expect(readArticles(tree(false))).toEqual([]);
});
