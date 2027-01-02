import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, vi } from "vitest";
import { Db, now } from "../server/db.ts";
import { fetchPage, htmlToText, isPublicAddress, parseCsv, tableToText, textFromFile } from "../server/ingest.ts";
import { chunkText, KnowledgeIndex, tokenize, type Embedder } from "../server/rag.ts";
import { seedSample } from "../server/seed.ts";

function sample() {
  const db = new Db(":memory:");
  seedSample(db);
  const { id } = db.get<{ id: string }>("SELECT id FROM assistants")!;
  return { id, index: new KnowledgeIndex(db) };
}

test("Uzbek spelling variants give the same tokens", () => {
  expect(tokenize("to‘lov ko'rib chiqish")).toEqual(tokenize("tölov körib çiqiş"));
});

test.each([
  ["соф фойда", "sof foyda"],
  ["тўловни тасдиқлаш", "to'lovni tasdiqlash"],
  ["бюджет маркетинга", "byudjet marketing"],
  ["сентябрь, октябрь", "sentabr, oktyabr"],
])("Cyrillic and Latin give the same tokens: %s", (cyrillic, latin) => {
  expect(tokenize(cyrillic)).toEqual(tokenize(latin));
});

test("numbers match whichever way thousands are separated", () => {
  expect(tokenize("1 250 000")).toEqual(tokenize("1,250,000"));
});

test.each([
  ["To'lovlarni kim tasdiqlaydi?", "To'lovlarni tasdiqlash tartibi"],
  ["остаток на конец месяца", "Движение денежных средств, сентябрь 2026"],
  ["marketing budget", "Budget 2026 by department"],
  ["sof foyda", "Moliyaviy natijalar, 2026-yil III chorak"],
])("finds the right document: %s", async (question, title) => {
  const { id, index } = sample();
  expect((await index.search(id, question))[0].title).toBe(title);
});

test("exact answers ignore case and punctuation", () => {
  const { id, index } = sample();
  expect(index.exactAnswer(id, "как закрыть месяц")?.content).toContain("Закрыть период");
  expect(index.exactAnswer(id, "как закрыть год")).toBeUndefined();
});

test("chunks keep all the text and stay within the size", () => {
  const text = Array.from({ length: 200 }, (_, i) => `Line ${i} ${"x".repeat(40)}`).join("\n");
  const chunks = chunkText(text).map((c) => c.text);
  expect(chunks.every((c) => c.length <= 1200)).toBe(true);
  expect(chunks.join("\n")).toBe(text);
  expect(chunkText("y".repeat(3000)).map((c) => c.text).join("")).toHaveLength(3000);
});

test("CSV rows carry their column names", async () => {
  expect(tableToText(parseCsv('Oy;Tushum\nYanvar;"1 200; taxminan"\n'))).toBe(
    "Oy: Yanvar | Tushum: 1 200; taxminan",
  );
  expect(await textFromFile("a.csv", Buffer.from('\ufeffa,b\n1,"say ""hi"""'))).toBe('a: 1 | b: say "hi"');
  await expect(textFromFile("a.exe", Buffer.from("x"))).rejects.toThrow("unsupported_file");
  await expect(textFromFile("a.pdf", Buffer.from("not a pdf"))).rejects.toThrow("unreadable_file");
});

test.each([
  [
    "a title above the table",
    [["Отчёт, сентябрь 2026", null, null], [null, null, null], ["Статья", "План", "Факт"], ["Выручка", 4800, 4820]],
    "Отчёт, сентябрь 2026\nСтатья: Выручка | План: 4800 | Факт: 4820",
  ],
  [
    "two rows of names",
    [["Modda", "III chorak", null], [null, "Reja", "Fakt"], ["Tushum", 4800, 4820]],
    "Modda: Tushum | III chorak Reja: 4800 | III chorak Fakt: 4820",
  ],
  ["years as names", [["Статья", 2025, 2026], ["Выручка", 4100, 4820]], "Статья: Выручка | 2025: 4100 | 2026: 4820"],
  ["no names", [["Выручка", 4800], ["Расходы", "1 200"]], "Выручка: 4800\nРасходы: 1 200"],
  ["a first column without a name", [[null, "Сумма"], ["Аренда", 5]], "#1: Аренда | Сумма: 5"],
  [
    "a table of words",
    [["", "Имя", "Отдел"], ["Смена 1", "Олег", "Продажи"], ["Смена 2", "Иван", "ИТ"]],
    "#1: Смена 1 | Имя: Олег | Отдел: Продажи\n#1: Смена 2 | Имя: Иван | Отдел: ИТ",
  ],
])("reads %s", (_, table, text) => {
  expect(tableToText(table)).toBe(text);
});

test("a Word file keeps its headings, and its figures keep their names", async () => {
  const text = await textFromFile("report.docx", await readFile(new URL("fixtures/report.docx", import.meta.url)));
  expect(text).toContain("# Отчёт за сентябрь 2026");
  expect(text).toContain("Статья: Выручка | План: 4800 | Факт: 4820");
});

test("merged cells in a web page", () => {
  const html = `<table><tr><th rowspan="2">Dept</th><th colspan="2">Q3</th></tr><tr><th>Plan</th><th>Fact</th></tr>
    <tr><td rowspan="2">Sales</td><td>5</td><td>6 &lt; 7</td></tr><tr><td>8</td><td>9</td></tr></table>`;
  expect(htmlToText(html)).toBe("Dept: Sales | Q3 Plan: 5 | Q3 Fact: 6 < 7\nDept: Sales | Q3 Plan: 8 | Q3 Fact: 9");
});

test("every piece of a long text says which section it belongs to", () => {
  const rows = (n: number) => Array.from({ length: 100 }, (_, i) => `Item ${n}.${i}: ${i * 10} mln`).join("\n");
  const plain = chunkText(`Report 2026\n\nAugust\n${rows(8)}\n\nSeptember\n${rows(9)}`);
  expect(plain.find((c) => c.text.includes("Item 8.99:"))!.context).toBe("Report 2026 > August");
  expect(plain.find((c) => c.text.includes("Item 9.99:"))!.context).toBe("Report 2026 > September");
  // Without a title, the first month must not stick to the second one.
  const months = chunkText(`August\n${rows(8)}\n\nSeptember\n${rows(9)}`);
  expect(months.find((c) => c.text.includes("Item 9.99:"))!.context).toBe("September");
  const marked = chunkText(`# Report\n## Costs\n### Rent\n${rows(1)}\n## Income\n${rows(2)}`);
  expect(marked.find((c) => c.text.includes("Item 1.99:"))!.context).toBe("Report > Costs > Rent");
  expect(marked.find((c) => c.text.includes("Item 2.99:"))!.context).toBe("Report > Income");
});

/** Stands in for the model: one direction per subject, in whatever language. */
function fakeModel(model = "fake") {
  const subjects = [/profit|прибыль|foyda/i, /salar|зарплат|oylik/i, /rent|аренд|ijara/i];
  const embed = vi.fn<Embedder["embed"]>(async (text) => {
    const vector = new Float32Array([...subjects.map((s) => Number(s.test(text))), 0.1]);
    const length = Math.hypot(...vector);
    return vector.map((v) => v / length);
  });
  return { model, embed };
}

function library(embedder: Embedder, db = new Db(":memory:")) {
  const { id } = db.get<{ id: string }>("SELECT id FROM assistants") ?? db.createAssistant({ name: "Test" });
  const index = new KnowledgeIndex(db, embedder);
  const add = (title: string, content: string) => {
    const entry = randomUUID();
    db.insert("knowledge", { id: entry, assistant_id: id, kind: "text", title, content, status: "published", updated_at: now() });
    index.invalidate(id);
    return entry;
  };
  const ready = () => vi.waitFor(() => expect(index.status(id).state).toBe("ready"));
  const vectors = () => db.get<{ n: number }>("SELECT COUNT(*) n FROM vectors")!.n;
  return { db, id, index, add, ready, vectors };
}

test("a question finds a text in another language", async () => {
  const { id, index, add, ready } = library(fakeModel());
  add("Sof foyda", "640 mln so'm");
  add("Аренда офиса", "48 млн сум");
  await ready();
  expect((await index.search(id, "net profit"))[0].title).toBe("Sof foyda");
  expect((await index.search(id, "office rent"))[0].title).toBe("Аренда офиса");
});

test("vectors are kept, renewed after a change and deleted with the text", async () => {
  const model = fakeModel();
  const { db, id, index, add, ready, vectors } = library(model);
  const entry = add("Sof foyda", "640 mln so'm");
  add("Аренда офиса", "48 млн сум");
  await ready();
  // "." only loads the model.
  const passages = (m = model) => m.embed.mock.calls.map(([text]) => text).filter((text) => text !== ".");
  expect(passages()).toHaveLength(2);

  db.update("knowledge", entry, { content: "700 mln so'm" });
  index.invalidate(id);
  await ready();
  expect(passages()).toHaveLength(3);
  await vi.waitFor(() => expect(vectors()).toBe(2));

  // After a restart nothing has to be computed again, unless the model is another one.
  const again = fakeModel();
  const restarted = library(again, db);
  restarted.index.start();
  await restarted.ready();
  expect(passages(again)).toEqual([]);
  const other = library(fakeModel("other"), db);
  other.index.start();
  await other.ready();
  expect(db.all("SELECT DISTINCT model FROM vectors")).toEqual([{ model: "other" }]);

  db.run("DELETE FROM knowledge WHERE id = ?", entry);
  expect(vectors()).toBe(1);
});

test("a text deleted while it is being prepared leaves nothing behind", async () => {
  const model = fakeModel();
  const { db, id, index, add, ready, vectors } = library(model);
  add("Аренда офиса", "48 млн сум");
  await ready();
  const entry = add("Sof foyda", "640 mln so'm");
  db.run("DELETE FROM knowledge WHERE id = ?", entry);
  index.invalidate(id);
  await ready();
  expect(vectors()).toBe(1);
});

test("without the model the search still goes by words", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { id, index, add } = library({ model: "broken", embed: async () => Promise.reject(new Error("no model")) });
  add("Sof foyda", "640 mln so'm");
  await vi.waitFor(() => expect(index.status(id).state).toBe("failed"));
  expect((await index.search(id, "sof foyda"))[0].title).toBe("Sof foyda");
  expect(await index.search(id, "net profit")).toEqual([]);
  expect(log).toHaveBeenCalledOnce();
});

test("HTML becomes readable text", () => {
  expect(htmlToText("<style>p{}</style><p>Tushum &amp; foyda</p><script>x()</script><p>5&nbsp;%</p>")).toBe(
    "Tushum & foyda\n5 %",
  );
});

test("internal addresses are never fetched", async () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "::1", "::ffff:127.0.0.1", "fd00::1", "2002:7f00:1::"]) {
    expect(isPublicAddress(a), a).toBe(false);
  }
  expect(isPublicAddress("8.8.8.8")).toBe(true);
  await expect(fetchPage("http://169.254.169.254/latest")).rejects.toThrow("bad_url");
  await expect(fetchPage("http://[::1]/")).rejects.toThrow("bad_url");
  await expect(fetchPage("file:///etc/passwd")).rejects.toThrow("bad_url");
  await expect(fetchPage("http://localhost:1/")).rejects.toThrow("site_unreachable");
});
