import { beforeEach, expect, test, vi } from "vitest";
import { Responder } from "../server/ai.ts";
import { createApp } from "../server/app.ts";
import { Auth } from "../server/auth.ts";
import { Cfo } from "../server/cfo.ts";
import { Chat } from "../server/chat.ts";
import { Db, now, type Assistant, type Staff } from "../server/db.ts";
import { Evals } from "../server/evals.ts";
import { KnowledgeIndex } from "../server/rag.ts";
import { Telegram } from "../server/telegram.ts";

vi.stubEnv("ANTHROPIC_API_KEY", "");
vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "");
vi.stubEnv("ANTHROPIC_PROFILE", "");

const PASSWORD = "a long password";

let db: Db;
let app: ReturnType<typeof createApp>;
let auth: Auth;
let owner: string;
/** One of everything in two projects. */
let mine: Record<string, string>;
let other: Record<string, string>;

const call = (method: string, path: string, cookie = "", json?: unknown) =>
  app.request(`/api${path}`, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: json === undefined ? undefined : JSON.stringify(json),
  });

const signIn = async (login: string, password: string) => {
  const response = await call("POST", "/login", "", { login, password });
  return { status: response.status, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
};

const hire = async (role: "operator" | "manager", login: string = role, projects = [mine.assistants]) => {
  const response = await call("POST", "/admin/staff", owner, { name: "Aziza", login, password: PASSWORD, role, projects });
  const list = await response.json();
  const id: string = list.at(-1).id;
  // What signing in gives. Hashing a password takes time on purpose, so that is not done where it isn't tested.
  return { id, list, cookie: `session=${auth.session(db.get<Staff>("SELECT * FROM staff WHERE id = ?", id))}` };
};

function project(name: string): Record<string, string> {
  const { id: assistant_id }: Assistant = db.createAssistant({ name });
  const at = { created_at: now(), updated_at: now() };
  const row = (table: string, values: Record<string, string | number>) => {
    db.insert(table, { id: `${table} of ${name}`, assistant_id, ...values });
    return `${table} of ${name}`;
  };
  return {
    assistants: assistant_id,
    conversations: row("conversations", { visitor: "x", lang: "en", ...at }),
    knowledge: row("knowledge", { kind: "text", title: name, content: "secret", updated_at: now() }),
    leads: row("leads", { name: "x", contact: "x", request: "x", status: "new", created_at: now() }),
    "telegram-users": row("telegram_users", { chat_id: 1, name: "x", username: "x", lang: "en", created_at: now() }),
    tests: row("test_questions", { question: "q", created_at: now() }),
  };
}

beforeEach(async () => {
  db = new Db(":memory:");
  const index = new KnowledgeIndex(db);
  const responder = new Responder(index);
  const chat = new Chat(db, responder);
  auth = new Auth(db, "main password");
  app = createApp({
    db, index, responder, chat, telegram: new Telegram(db, chat), cfo: new Cfo(db, index),
    evals: new Evals(db, index, responder), auth,
  });
  mine = project("Mine");
  other = project("Other");
  owner = `session=${auth.session()}`;
});

/** Every address of the dashboard's API, with the ids of one project put in. */
const requests = (ids: Record<string, string>) =>
  app.routes
    .filter(({ method, path }) => method !== "ALL" && path.startsWith("/api/admin/"))
    .map(({ method, path }) => {
      const kind = path.split("/")[3];
      return { method, path: path.slice(4).replace(":id", encodeURI(ids[kind] ?? "none")), kind };
    });

const statusOf = async (cookie: string, { method, path }: { method: string; path: string }) =>
  (await call(method, path, cookie, method === "GET" ? undefined : {})).status;

test("nothing of a project can be reached by people who only work in another", async () => {
  const { cookie } = await hire("manager");
  const about = requests(other).filter(({ path }) => !/^\/admin\/(me|assistants$)/.test(path));
  expect(about.length).toBeGreaterThan(25);
  for (const request of about) {
    expect([403, 404], `${request.method} ${request.path}`).toContain(await statusOf(cookie, request));
  }
  expect(db.get("SELECT 1 FROM assistants WHERE id = ?", other.assistants)).toBeDefined();
  expect(db.get("SELECT 1 FROM knowledge WHERE id = ?", other.knowledge)).toBeDefined();
});

test("an operator has the conversations and the requests, and nothing else", async () => {
  const { cookie } = await hire("operator");
  const open: string[] = [];
  for (const request of requests(mine)) {
    if ((await statusOf(cookie, request)) !== 403) open.push(`${request.method} ${request.path}`);
  }
  const at = `/admin/assistants/${mine.assistants}`;
  const [conversation, lead] = [encodeURI(mine.conversations), encodeURI(mine.leads)];
  expect(open.sort()).toEqual(
    [
      "GET /admin/assistants",
      `GET ${at}/overview`,
      `GET ${at}/conversations`,
      `POST ${at}/conversations/read`,
      `GET ${at}/leads`,
      `GET ${at}/leads.csv`,
      `GET /admin/conversations/${conversation}/messages`,
      `PATCH /admin/conversations/${conversation}`,
      `POST /admin/conversations/${conversation}/reply`,
      `PATCH /admin/leads/${lead}`,
      "POST /admin/me/password",
    ].sort(),
  );
});

test("a manager runs the project, but can't add or delete one, or see the staff", async () => {
  const { cookie } = await hire("manager");
  const closed: string[] = [];
  for (const request of requests(mine)) {
    if ((await statusOf(cookie, request)) === 403) closed.push(`${request.method} ${request.path}`);
  }
  expect(closed.sort()).toEqual(
    [
      "POST /admin/assistants",
      `DELETE /admin/assistants/${mine.assistants}`,
      "GET /admin/staff",
      "POST /admin/staff",
      "PATCH /admin/staff/none",
      "DELETE /admin/staff/none",
    ].sort(),
  );
});

test("an address that nobody has decided about is closed to staff", async () => {
  const { cookie } = await hire("manager");
  for (const path of ["/admin/something-new", "/admin/constructor/x", `/admin/tests/${other.assistants}`, "/admin//"]) {
    expect([403, 404], path).toContain((await call("GET", path, cookie)).status);
  }
});

test("people see their own projects only", async () => {
  const { cookie } = await hire("operator");
  const seen = await (await call("GET", "/admin/assistants", cookie)).json();
  expect(seen.assistants.map((a: Assistant) => a.name)).toEqual(["Mine"]);
  expect(seen.user).toEqual({ name: "Aziza", role: "operator" });
  const all = await (await call("GET", "/admin/assistants", owner)).json();
  expect(all.assistants).toHaveLength(2);
  expect(all.user.role).toBe("owner");
});

test("a login is not case sensitive, and a password is never given back", async () => {
  const { list } = await hire("operator", "Aziza@Example.uz");
  expect(list[0]).toMatchObject({ login: "aziza@example.uz", projects: [mine.assistants] });
  expect(JSON.stringify(list)).not.toContain("password");
  expect(db.get<{ password: string }>("SELECT password FROM staff")!.password).not.toContain(PASSWORD);
  expect((await signIn(" AZIZA@example.uz ", PASSWORD)).status).toBe(200);
  expect((await signIn("aziza@example.uz", "main password")).status).toBe(401);
  expect((await signIn("nobody", PASSWORD)).status).toBe(401);
  expect((await signIn("", PASSWORD)).status).toBe(401);
});

test("a login can't be used twice, and a short password is refused", async () => {
  await hire("operator", "aziza");
  const person = { name: "B", login: "aziza", password: PASSWORD, role: "operator", projects: [] };
  const again = await call("POST", "/admin/staff", owner, person);
  expect(await again.json()).toEqual({ error: "login_taken" });
  expect((await call("POST", "/admin/staff", owner, { ...person, login: "b.b", password: "short" })).status).toBe(400);
  expect(await (await call("GET", "/admin/staff", owner)).json()).toHaveLength(1);
});

test("a change of role or projects counts at once", async () => {
  const { id, cookie } = await hire("operator");
  const knowledge = (ids: Record<string, string>) => call("GET", `/admin/assistants/${ids.assistants}/knowledge`, cookie);
  expect((await knowledge(mine)).status).toBe(403);
  await call("PATCH", `/admin/staff/${id}`, owner, { role: "manager", projects: [other.assistants, "deleted"] });
  expect((await knowledge(mine)).status).toBe(404);
  expect((await knowledge(other)).status).toBe(200);
});

test("a new password or leaving ends the session", async () => {
  const first = await hire("operator", "first");
  const second = await hire("operator", "second");
  const status = async (cookie: string) => (await call("GET", "/admin/assistants", cookie)).status;
  await call("PATCH", `/admin/staff/${first.id}`, owner, { password: "another password" });
  expect(await status(first.cookie)).toBe(401);
  expect(await status(second.cookie)).toBe(200);
  await call("DELETE", `/admin/staff/${second.id}`, owner);
  expect(await status(second.cookie)).toBe(401);
  expect(await status(owner)).toBe(200);
});

test("people change their own password, and stay signed in where they did", async () => {
  const { cookie } = await hire("operator");
  const change = (current: string, password: string) => call("POST", "/admin/me/password", cookie, { current, password });
  expect(await (await change("not this one", "a new password")).json()).toEqual({ error: "wrong_password" });
  const done = await change(PASSWORD, "a new password");
  const renewed = done.headers.get("set-cookie")!.split(";")[0];
  expect((await call("GET", "/admin/assistants", renewed)).status).toBe(200);
  expect((await call("GET", "/admin/assistants", cookie)).status).toBe(401);
  expect((await signIn("operator", "a new password")).status).toBe(200);
  expect((await call("POST", "/admin/me/password", owner, { current: "main password", password: PASSWORD })).status).toBe(403);
});

test("a session can't be turned into someone else's", async () => {
  const { id, cookie } = await hire("operator");
  const [expires, , signature] = cookie.replace("session=", "").split(".");
  const boss = await hire("manager", "boss");
  for (const forged of [`${expires}.${signature}`, `${expires}.${boss.id}.${signature}`, `${expires}9.${id}.${signature}`, `${expires}.${id}.`, ".."]) {
    expect((await call("GET", "/admin/assistants", `session=${forged}`)).status).toBe(401);
  }
});

test("guessing a password is slowed down", async () => {
  await hire("operator");
  for (let i = 0; i < 10; i++) await signIn("operator", "wrong");
  expect((await signIn("operator", PASSWORD)).status).toBe(429);
  expect((await signIn("", "main password")).status).toBe(200);
}, 15_000);
