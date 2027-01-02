import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Responder } from "../server/ai.ts";
import { createApp } from "../server/app.ts";
import { Auth } from "../server/auth.ts";
import { Cfo } from "../server/cfo.ts";
import { Chat } from "../server/chat.ts";
import { Db, type TelegramUser } from "../server/db.ts";
import { Evals } from "../server/evals.ts";
import { KnowledgeIndex } from "../server/rag.ts";
import { seedSample } from "../server/seed.ts";
import { splitMessage, Telegram } from "../server/telegram.ts";
import { fakeTelegram, TOKEN } from "./fake-telegram.ts";

for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE"]) vi.stubEnv(name, "");

let fake: Awaited<ReturnType<typeof fakeTelegram>>;
let db: Db;
let telegram: Telegram;
let base: string;
let request: (method: string, path: string, body?: object) => Promise<{ status: number; json: any; text: string }>;

beforeEach(async () => {
  fake = await fakeTelegram();
  db = new Db(":memory:");
  seedSample(db);
  const index = new KnowledgeIndex(db);
  const responder = new Responder(index);
  const chat = new Chat(db, responder);
  telegram = new Telegram(db, chat, { apiUrl: fake.url, publicUrl: "https://chat.example.com", retryMs: 20 });
  const auth = new Auth(db, "secret");
  const app = createApp({ db, index, responder, chat, telegram, cfo: new Cfo(db, index), evals: new Evals(db, index, responder), auth });
  request = async (method, path, body) => {
    const response = await app.request(`/api/admin${path}`, {
      method,
      headers: { "content-type": "application/json", cookie: `session=${auth.session()}` },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) };
  };
  base = `/assistants/${db.get<{ id: string }>("SELECT id FROM assistants")!.id}`;
});
afterEach(() => {
  telegram.stopAll();
  fake.close();
});

const connect = () => request("POST", `${base}/telegram`, { token: TOKEN });
const user = (id: number) => db.get<TelegramUser>("SELECT * FROM telegram_users WHERE chat_id = ?", id)!;
const setUser = (id: number, body: object) =>
  request("PATCH", `/telegram-users/${encodeURIComponent(user(id).id)}`, body);
const heard = (id: number, part: string) =>
  vi.waitFor(() => expect(fake.sent.filter((m) => m.chat_id === id).map((m) => m.text).join("\n")).toContain(part));
const approve = async (id: number) => {
  fake.write(id, "/start");
  await heard(id, "private");
  await setUser(id, { status: "approved" });
  await heard(id, "You now have access");
};

test("a stranger gets no answers until approved", async () => {
  expect((await connect()).json).toMatchObject({ connected: true, username: "cfo_test_bot", access: "approval" });
  fake.write(7, "marketing budget");
  await heard(7, "This bot is private");
  expect(JSON.stringify(fake.sent)).not.toContain("620");
  await setUser(7, { status: "approved" });
  fake.write(7, "marketing budget");
  await heard(7, "Marketing: 620 mln UZS");
  await setUser(7, { status: "blocked" });
  const before = fake.sent.length;
  fake.write(7, "marketing budget");
  fake.write(8, "hi");
  await heard(8, "private");
  expect(fake.sent.filter((m) => m.chat_id === 7)).toHaveLength(before);
});

test("open access answers everyone except blocked people", async () => {
  await connect();
  await request("PATCH", `${base}/telegram`, { access: "open" });
  fake.write(7, "marketing budget");
  await heard(7, "620");
});

test("the token never leaves the server", async () => {
  await connect();
  for (const path of [`${base}/telegram`, "/assistants", `${base}/conversations`]) {
    expect((await request("GET", path)).text).not.toContain(TOKEN);
  }
});

test("an operator's reply reaches Telegram, and the AI stays quiet", async () => {
  await connect();
  await approve(7);
  fake.write(7, "marketing budget");
  await heard(7, "620");
  const id = user(7).conversation_id;
  expect((await request("POST", `/conversations/${id}/reply`, { text: "Aziz here" })).status).toBe(200);
  await heard(7, "Aziz here");
  const before = fake.sent.length;
  fake.write(7, "sales budget");
  await vi.waitFor(() =>
    expect(db.get("SELECT 1 x FROM messages WHERE conversation_id = ? AND content = 'sales budget'", id)).toBeTruthy(),
  );
  expect(fake.sent).toHaveLength(before);

  fake.state.blockedBy = 7;
  const failed = await request("POST", `/conversations/${id}/reply`, { text: "Not delivered" });
  expect(failed).toMatchObject({ status: 400, json: { error: "telegram_blocked" } });
  expect(db.get("SELECT 1 x FROM messages WHERE content = 'Not delivered'")).toBeUndefined();
});

test("chosen people hear about waiting users once per wait", async () => {
  await connect();
  await approve(1);
  await setUser(1, { notify: true });
  await approve(7);
  fake.write(7, "weather in Samarkand");
  await heard(1, `https://chat.example.com/conversations/${user(7).conversation_id ?? ""}`);
  fake.write(7, "football results");
  await vi.waitFor(() => expect(fake.sent.filter((m) => m.chat_id === 7 && m.text.includes("operator"))).toHaveLength(2));
  expect(fake.sent.filter((m) => m.chat_id === 1 && m.text.includes("needs an operator"))).toHaveLength(1);
});

test("/new starts a new conversation, and quick messages share one", async () => {
  await connect();
  await approve(7);
  fake.write(7, "marketing budget");
  fake.write(7, "sales budget");
  await vi.waitFor(() => expect(fake.sent.filter((m) => m.text.includes("620"))).toHaveLength(2));
  const first = user(7).conversation_id;
  expect(db.all("SELECT id FROM conversations WHERE visitor = 'User 7'")).toHaveLength(1);
  fake.write(7, "/new");
  await heard(7, "New conversation started");
  fake.write(7, "marketing budget");
  await vi.waitFor(() => expect(user(7).conversation_id).not.toBeOneOf([null, first]));
});

test("groups are ignored; photos and other languages are handled", async () => {
  await connect();
  fake.write(-5, "marketing budget", { type: "group" });
  await approve(7);
  expect(user(-5)).toBeUndefined();
  fake.write(7, undefined);
  await heard(7, "only read text");
  fake.write(9, "salom", { language_code: "uz" });
  await heard(9, "Bu bot yopiq");
});

test("bad tokens and bots used elsewhere are refused", async () => {
  expect((await request("POST", `${base}/telegram`, { token: "nonsense" })).json.error).toBe("telegram_token");
  expect((await request("POST", `${base}/telegram`, { token: `2000:${"b".repeat(35)}` })).json.error).toBe("telegram_token");
  fake.state.webhook = "https://other.example.com";
  expect((await connect()).json.error).toBe("telegram_in_use");
  fake.state.webhook = "";
  await connect();
  const other = (await request("POST", "/assistants", { name: "Other" })).json;
  expect((await request("POST", `/assistants/${other.id}/telegram`, { token: TOKEN })).json.error).toBe("telegram_in_use");
});

test("a revoked token is shown as a problem", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await connect();
  fake.state.revoked = true;
  fake.write(7, "hi");
  await vi.waitFor(async () => expect((await request("GET", `${base}/telegram`)).json.error).toBe("telegram_token"));
});

test("long replies are split without losing text", () => {
  const lines = Array.from({ length: 300 }, (_, i) => `row ${i} ${"x".repeat(30)}`).join("\n");
  const parts = splitMessage(lines);
  expect(parts.every((p) => p.length <= 4096)).toBe(true);
  expect(parts.join("\n")).toBe(lines);
  expect(splitMessage("y".repeat(9000)).join("")).toHaveLength(9000);
});
