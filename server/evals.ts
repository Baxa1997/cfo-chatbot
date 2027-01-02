import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Responder } from "./ai.ts";
import {
  now, type Assistant, type Db, type Lang, type TestQuestion, type TestResult, type TestRun,
} from "./db.ts";
import type { KnowledgeIndex } from "./rag.ts";

/** Questions that one assistant may have. */
export const QUESTION_LIMIT = 200;
const KEPT_RUNS = 20;
const AT_ONCE = 4;

/**
 * answered_unknown  it should have said that it doesn't know
 * no_answer         it said that it doesn't know, but the documents should cover it
 * found_only        it found an answer, and there is no right answer to compare it with
 * no_claude         found an answer, but without Claude nobody can compare it
 * unavailable       Claude could not be asked
 */
type Code = "" | "answered_unknown" | "no_answer" | "found_only" | "no_claude" | "unavailable";
type Outcome = Pick<TestResult, "status" | "answer" | "note"> & { code: Code; sources: string[] };

export interface TestSummary extends Pick<TestQuestion, "id" | "question" | "expected" | "known"> {
  /** Undefined until it has been checked. */
  result?: Pick<TestResult, "status" | "code" | "note" | "answer"> & { sources: string[] };
  /** It passed the time before, and doesn't now. */
  worse: boolean;
}

/** Asks an assistant its owner's questions and says which answers are right. */
export class Evals {
  private db: Db;
  private index: KnowledgeIndex;
  private responder: Responder;

  constructor(db: Db, index: KnowledgeIndex, responder: Responder) {
    this.db = db;
    this.index = index;
    this.responder = responder;
    // Cut short when the server stopped. Half a score says nothing.
    db.run("DELETE FROM test_runs WHERE finished_at = ''");
  }

  status(assistantId: string) {
    const last = new Map(
      this.db
        .all<TestResult>(
          `SELECT r.*, MAX(r.run_id) FROM test_results r JOIN test_questions q ON q.id = r.question_id
           WHERE q.assistant_id = ? GROUP BY r.question_id`,
          assistantId,
        )
        .map((result) => [result.question_id, result]),
    );
    // The time before that it could be checked.
    const before = new Map<string, TestResult["status"]>();
    for (const result of this.db.all<TestResult>(
      `SELECT r.question_id, r.run_id, r.status FROM test_results r JOIN test_questions q ON q.id = r.question_id
       WHERE q.assistant_id = ? AND r.status != 'unchecked' ORDER BY r.run_id`,
      assistantId,
    )) {
      if (result.run_id < last.get(result.question_id)!.run_id) before.set(result.question_id, result.status);
    }
    return {
      limit: QUESTION_LIMIT,
      live: this.responder.live,
      search: this.index.status(assistantId),
      runs: this.db.all<TestRun>(
        "SELECT * FROM test_runs WHERE assistant_id = ? ORDER BY id DESC LIMIT 10",
        assistantId,
      ),
      questions: this.questions(assistantId).map(({ id, question, expected, known }): TestSummary => {
        const result = last.get(id);
        return {
          id, question, expected, known,
          worse: result?.status === "failed" && before.get(id) === "passed",
          result: result && {
            status: result.status, code: result.code, note: result.note, answer: result.answer,
            sources: JSON.parse(result.sources) as string[],
          },
        };
      }),
    };
  }

  private questions(assistantId: string) {
    return this.db.all<TestQuestion>(
      "SELECT * FROM test_questions WHERE assistant_id = ? ORDER BY created_at, rowid",
      assistantId,
    );
  }

  /** False if there would be too many. */
  add(assistantId: string, questions: { question: string; expected: string; known: boolean }[]): boolean {
    if (this.questions(assistantId).length + questions.length > QUESTION_LIMIT) return false;
    this.db.transaction(() => {
      for (const { question, expected, known } of questions) {
        this.db.insert("test_questions", {
          id: randomUUID(), assistant_id: assistantId, question, created_at: now(),
          expected: known ? expected : "", known: Number(known),
        });
      }
    });
    return true;
  }

  change(id: string, { question, expected, known }: { question: string; expected: string; known: boolean }) {
    this.db.update("test_questions", id, { question, known: Number(known), expected: known ? expected : "" });
    // They were about the question as it was.
    this.db.run("DELETE FROM test_results WHERE question_id = ?", id);
  }

  /**
   * Starts a run in the background. Undefined if there is nothing to ask or one is running already.
   * `appHelp`: the assistant answers in an application's own chat, which changes how it is told to answer.
   */
  start(assistant: Assistant, options: { lang: Lang; appHelp: boolean }): Promise<void> | undefined {
    const questions = this.questions(assistant.id);
    const running = this.db.get(
      "SELECT 1 FROM test_runs WHERE assistant_id = ? AND finished_at = ''",
      assistant.id,
    );
    if (running || !questions.length) return undefined;
    const run = this.db.insert("test_runs", {
      assistant_id: assistant.id, total: questions.length, started_at: now(),
    });
    return this.run(run, assistant, questions, options).catch((error) => {
      console.error("A test run stopped:", error);
      this.db.run("DELETE FROM test_runs WHERE id = ?", run);
    });
  }

  private async run(
    run: number, assistant: Assistant, questions: TestQuestion[], options: { lang: Lang; appHelp: boolean },
  ) {
    const { db } = this;
    // Documents that were just changed are found by words only for a while, which would lower the score.
    while (this.index.status(assistant.id).state === "preparing") await sleep(500);

    const queue = [...questions];
    const work = async () => {
      for (let question = queue.shift(); question; question = queue.shift()) {
        const outcome = await this.check(assistant, question, options);
        const current = db.get<TestQuestion>("SELECT * FROM test_questions WHERE id = ?", question.id);
        const same = current && (["question", "expected", "known"] as const).every((k) => current[k] === question[k]);
        // Changed or deleted in the meantime, or the whole assistant was.
        if (!same || !db.get("SELECT 1 FROM test_runs WHERE id = ?", run)) {
          db.run("UPDATE test_runs SET total = total - 1 WHERE id = ?", run);
          continue;
        }
        db.insert("test_results", {
          run_id: run, question_id: question.id, ...outcome, sources: JSON.stringify(outcome.sources),
        });
        db.run(
          "UPDATE test_runs SET done = done + 1, passed = passed + ? WHERE id = ?",
          Number(outcome.status === "passed"),
          run,
        );
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    db.run("UPDATE test_runs SET finished_at = ? WHERE id = ?", now(), run);
    db.run(
      `DELETE FROM test_runs WHERE assistant_id = ? AND id NOT IN
         (SELECT id FROM test_runs WHERE assistant_id = ? ORDER BY id DESC LIMIT ?)`,
      assistant.id, assistant.id, KEPT_RUNS,
    );
  }

  private async check(
    assistant: Assistant, { question, expected, known }: TestQuestion, options: { lang: Lang; appHelp: boolean },
  ): Promise<Outcome> {
    const { responder } = this;
    const answer = await responder.answer({
      assistant, text: question, lang: assistant.default_lang, history: [], tasks: options.appHelp ? [] : undefined,
    });
    const outcome = (status: Outcome["status"], code: Code, note = ""): Outcome => ({
      status, code, note, answer: answer.text, sources: answer.sources,
    });

    // An answer that could not be written must not count as an honest "I don't know".
    if (answer.failed) return outcome("unchecked", "unavailable");
    if (!known) return answer.answered ? outcome("failed", "answered_unknown") : outcome("passed", "");
    if (!answer.answered) return outcome("failed", "no_answer");
    if (!expected) return outcome("passed", "found_only");
    if (!responder.live) return outcome("unchecked", "no_claude");
    try {
      const { passed, reason } = await responder.judge({
        question, expected, answer: answer.text, lang: options.lang,
      });
      return outcome(passed ? "passed" : "failed", "", reason);
    } catch (error) {
      console.error("An answer could not be checked:", error);
      return outcome("unchecked", "unavailable");
    }
  }
}
