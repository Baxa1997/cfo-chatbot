/**
 * Measures the knowledge search: `npm run eval:search`.
 * --words leaves the model out, --misses lists the questions that failed in the tuning half.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Db, now } from "../../server/db.ts";
import { LocalEmbedder, MODEL } from "../../server/embed.ts";
import { KnowledgeIndex } from "../../server/rag.ts";
import { DOCUMENTS, QUESTIONS, type Group } from "./cases.ts";

const db = new Db(":memory:");
const { id } = db.createAssistant({ name: "Evaluation" });
for (const [title, content] of Object.values(DOCUMENTS)) {
  db.insert("knowledge", { id: randomUUID(), assistant_id: id, kind: "text", title, content, status: "published", updated_at: now() });
}
const embedder = process.argv.includes("--words")
  ? undefined
  : new LocalEmbedder(MODEL, join(process.env.DATA_DIR || "./data", "models"));
const index = new KnowledgeIndex(db, embedder);
index.start();
while (index.status(id).state === "preparing") await sleep(200);
console.log(`Search by meaning: ${index.status(id).state}`);

// Every other question is held out: settings are chosen on the first half and reported on the second.
for (const half of ["tuning", "held out"] as const) {
  const totals = new Map<Group | "all", { first: number; six: number; n: number }>();
  for (const [i, [group, text, document]] of QUESTIONS.entries()) {
    if ((i % 2 === 0) !== (half === "tuning")) continue;
    const found = await index.search(id, text);
    const rank = found.findIndex((p) => p.title === DOCUMENTS[document][0]);
    for (const key of [group, "all"] as const) {
      const t = totals.get(key) ?? { first: 0, six: 0, n: 0 };
      t.n++;
      if (rank === 0) t.first++;
      if (rank >= 0) t.six++;
      totals.set(key, t);
    }
    if (rank < 0 && process.argv.includes("--misses") && half === "tuning") console.log(`  missed: ${text}`);
  }
  console.log(`\n${half}`);
  for (const [group, t] of totals) {
    console.log(`  ${group.padEnd(15)} first ${String(t.first).padStart(2)}/${t.n}   in the top six ${String(t.six).padStart(2)}/${t.n}`);
  }
}
await embedder?.close();
