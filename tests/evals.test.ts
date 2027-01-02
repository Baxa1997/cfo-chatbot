import type Anthropic from "@anthropic-ai/sdk";
import { expect, test, vi } from "vitest";
import { Responder } from "../server/ai.ts";
import { Db, now, type Assistant } from "../server/db.ts";
import { Evals, QUESTION_LIMIT } from "../server/evals.ts";
import { KnowledgeIndex } from "../server/rag.ts";

vi.stubEnv("ANTHROPIC_API_KEY", "");
vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "");
vi.stubEnv("ANTHROPIC_PROFILE", "");

type Body = Anthropic.Beta.MessageCreateParamsNonStreaming;
const textOf = (body: Body) => JSON.stringify(body.messages);
const isJudge = (body: Body) => textOf(body).includes("<right_answer>");

/** Claude, played by two functions: one writes the answers, the other compares them. */
function claude(answer: (body: Body) => object, judge: (body: Body) => object = () => ({ passed: true, reason: "Same." })) {
  const create = vi.fn(async (body: Body) => ({
    stop_reason: "end_turn",
    content: [{ type: "text", text: JSON.stringify(isJudge(body) ? judge(body) : answer(body)) }],
  }));
  return { client: { beta: { messages: { create } } } as unknown as Anthropic, create };
}
const found = (reply: string) => ({ reply, answered: true, needs_operator: false, source_ids: [] });
const missing = { reply: "I don't know.", answered: false, needs_operator: true, source_ids: [] };

function setUp(client?: Anthropic) {
  const db = new Db(":memory:");
  const assistant: Assistant = db.createAssistant({ name: "Shop", default_lang: "en" });
  db.insert("knowledge", {
    id: "k", assistant_id: assistant.id, kind: "text", title: "Returns", status: "published", updated_at: now(),
    content: "Goods can be returned within 10 days.",
  });
  const index = new KnowledgeIndex(db);
  const responder = new Responder(index, client);
  const evals = new Evals(db, index, responder);
  const run = async () => {
    await evals.start(assistant, { lang: "en", appHelp: false });
    return evals.status(assistant.id);
  };
  const add = (question: string, expected = "", known = true) => evals.add(assistant.id, [{ question, expected, known }]);
  return { db, index, responder, assistant, evals, run, add };
}

test("an answer is compared with the right one", async () => {
  const { client, create } = claude(
    () => found("Within 10 days."),
    (body) => textOf(body).includes("14 days") ? { passed: false, reason: "10 days, not 14." } : { passed: true, reason: "Same." },
  );
  const { add, run } = setUp(client);
  add("How long can I return goods?", "10 days");
  add("How long is the return period?", "14 days");
  const { questions, runs } = await run();
  expect(questions.map((q) => q.result)).toEqual([
    { status: "passed", code: "", note: "Same.", answer: "Within 10 days.", sources: [] },
    { status: "failed", code: "", note: "10 days, not 14.", answer: "Within 10 days.", sources: [] },
  ]);
  expect(runs[0]).toMatchObject({ total: 2, done: 2, passed: 1 });
  expect(runs[0].finished_at).not.toBe("");
  expect(create).toHaveBeenCalledTimes(4);
});

test("what the documents don't cover must be left unanswered, and the other way round", async () => {
  const { client, create } = claude((body) => textOf(body).includes("weather") ? found("Sunny.") : missing);
  const { add, run } = setUp(client);
  add("What is the weather?", "ignored", false);
  add("Who is the president?", "", false);
  add("How long can I return goods?", "10 days");
  const { questions } = await run();
  expect(questions.map((q) => [q.result?.status, q.result?.code])).toEqual([
    ["failed", "answered_unknown"],
    ["passed", ""],
    ["failed", "no_answer"],
  ]);
  expect(questions[0].expected).toBe("");
  // Nothing of this needs comparing.
  expect(create.mock.calls.filter(([body]) => isJudge(body))).toHaveLength(0);
});

test("when Claude can't be asked, that is neither right nor wrong", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { client } = claude(
    (body) => { if (textOf(body).includes("weather")) throw new Error("down"); return found("10 days."); },
    () => { throw new Error("down"); },
  );
  const { add, run } = setUp(client);
  add("What is the weather?", "", false);
  add("How long can I return goods?", "10 days");
  const { questions, runs } = await run();
  expect(questions.map((q) => [q.result?.status, q.result?.code])).toEqual([
    ["unchecked", "unavailable"],
    ["unchecked", "unavailable"],
  ]);
  expect(runs[0]).toMatchObject({ done: 2, passed: 0 });
});

test("without Claude it says what it could not check", async () => {
  const { add, run } = setUp();
  add("goods returned within days", "10 days");
  add("goods returned within days");
  add("zebra", "", false);
  const { live, questions } = await run();
  expect(live).toBe(false);
  expect(questions.map((q) => [q.result?.status, q.result?.code])).toEqual([
    ["unchecked", "no_claude"],
    ["passed", "found_only"],
    ["passed", ""],
  ]);
});

test("an answer that got worse is pointed out, also after a time when it could not be checked", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let verdict: () => object = () => ({ passed: true, reason: "" });
  const { add, run } = setUp(claude(() => found("10 days."), () => verdict()).client);
  add("How long can I return goods?", "10 days");
  expect((await run()).questions[0].worse).toBe(false);
  verdict = () => { throw new Error("down"); };
  expect((await run()).questions[0].worse).toBe(false);
  verdict = () => ({ passed: false, reason: "" });
  expect((await run()).questions[0].worse).toBe(true);
  expect((await run()).questions[0].worse).toBe(false);
});

test("a changed question has to be checked again", async () => {
  const { add, run, evals, assistant } = setUp(claude(() => found("10 days.")).client);
  add("How long can I return goods?", "10 days");
  const [{ id }] = (await run()).questions;
  evals.change(id, { question: "How long?", expected: "10 days", known: true });
  expect(evals.status(assistant.id).questions[0]).toMatchObject({ question: "How long?", result: undefined, worse: false });
});

test("one run at a time, and a question deleted during it is left out of the score", async () => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const create = vi.fn(async () => {
    await gate;
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(found("10 days.")) }] };
  });
  const { add, evals, assistant, db } = setUp({ beta: { messages: { create } } } as unknown as Anthropic);
  const options = { lang: "en", appHelp: false } as const;
  expect(evals.start(assistant, options)).toBeUndefined();
  add("First?");
  add("Second?");
  const running = evals.start(assistant, options);
  expect(evals.start(assistant, options)).toBeUndefined();
  db.run("DELETE FROM test_questions WHERE question = 'First?'");
  release();
  await running;
  expect(evals.status(assistant.id).runs).toMatchObject([{ total: 1, done: 1, passed: 1 }]);
});

test("deleting the assistant during a run does no harm", async () => {
  const { add, evals, assistant, db } = setUp(claude(() => found("10 days.")).client);
  add("First?");
  const running = evals.start(assistant, { lang: "en", appHelp: false });
  db.run("DELETE FROM assistants WHERE id = ?", assistant.id);
  await running;
  expect(db.all("SELECT * FROM test_runs")).toEqual([]);
});

test("a run that the server's stop cut short is forgotten, and old ones are not kept for ever", async () => {
  const { add, run, db, index, responder, assistant } = setUp(claude(() => found("10 days.")).client);
  add("First?");
  for (let i = 0; i < 22; i++) await run();
  expect(db.all("SELECT * FROM test_runs")).toHaveLength(20);
  db.insert("test_runs", { assistant_id: assistant.id, total: 1, started_at: now() });
  new Evals(db, index, responder);
  expect(db.all("SELECT * FROM test_runs WHERE finished_at = ''")).toEqual([]);
});

test("there is a limit to the number of questions, and nothing is added beyond it", () => {
  const { evals, assistant, add } = setUp();
  const many = Array.from({ length: QUESTION_LIMIT }, (_, i) => ({ question: `${i}?`, expected: "", known: true }));
  expect(evals.add(assistant.id, many)).toBe(true);
  expect(add("One more?")).toBe(false);
  expect(evals.status(assistant.id).questions).toHaveLength(QUESTION_LIMIT);
});

test("the questions of an application's chat are answered the way its users get them", async () => {
  const { client, create } = claude(() => found("Press Create."));
  const { add, evals, assistant } = setUp(client);
  add("How do I create an invoice?");
  await evals.start(assistant, { lang: "en", appHelp: true });
  expect(JSON.stringify(create.mock.calls[0][0].system)).toContain("About this chat");
});
