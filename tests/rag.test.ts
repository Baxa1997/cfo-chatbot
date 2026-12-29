import { expect, test } from "vitest";
import { Db } from "../server/db.ts";
import { fetchPage, htmlToText, isPublicAddress, parseCsv, tableToText, textFromFile } from "../server/ingest.ts";
import { chunkText, KnowledgeIndex, tokenize } from "../server/rag.ts";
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

test("numbers match whichever way thousands are separated", () => {
  expect(tokenize("1 250 000")).toEqual(tokenize("1,250,000"));
});

test.each([
  ["To'lovlarni kim tasdiqlaydi?", "To'lovlarni tasdiqlash tartibi"],
  ["остаток на конец месяца", "Движение денежных средств, сентябрь 2026"],
  ["marketing budget", "Budget 2026 by department"],
  ["sof foyda", "Moliyaviy natijalar, 2026-yil III chorak"],
])("finds the right document: %s", (question, title) => {
  const { id, index } = sample();
  expect(index.search(id, question)[0].title).toBe(title);
});

test("exact answers ignore case and punctuation", () => {
  const { id, index } = sample();
  expect(index.exactAnswer(id, "как закрыть месяц")?.content).toContain("Закрыть период");
  expect(index.exactAnswer(id, "как закрыть год")).toBeUndefined();
});

test("chunks keep all the text and stay within the size", () => {
  const text = Array.from({ length: 200 }, (_, i) => `Line ${i} ${"x".repeat(40)}`).join("\n");
  const chunks = chunkText(text);
  expect(chunks.every((c) => c.length <= 1200)).toBe(true);
  expect(chunks.join("\n")).toBe(text);
  expect(chunkText("y".repeat(3000)).join("")).toHaveLength(3000);
});

test("CSV rows carry their column names", async () => {
  expect(tableToText(parseCsv('Oy;Tushum\nYanvar;"1 200; taxminan"\n'))).toBe(
    "Oy: Yanvar | Tushum: 1 200; taxminan",
  );
  expect(await textFromFile("a.csv", Buffer.from('\ufeffa,b\n1,"say ""hi"""'))).toBe('a: 1 | b: say "hi"');
  await expect(textFromFile("a.exe", Buffer.from("x"))).rejects.toThrow("unsupported_file");
  await expect(textFromFile("a.pdf", Buffer.from("not a pdf"))).rejects.toThrow("unreadable_file");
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
