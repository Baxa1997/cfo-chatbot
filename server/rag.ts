import { createHash } from "node:crypto";
import type { Db, Knowledge } from "./db.ts";

export interface Passage {
  knowledgeId: string;
  title: string;
  text: string;
  score: number;
  /** Share (0-1) of the question's informative words found in the passage. */
  coverage: number;
  /** How close the meaning is, if the passage has a vector. */
  similarity?: number;
}

/** Turns a text into a vector. Texts that mean the same have vectors that are close together, in any language. */
export interface Embedder {
  /** Names the model and its settings. Vectors from different models can't be compared. */
  readonly model: string;
  embed(text: string): Promise<Float32Array>;
}

/**
 * off: no model, so the search goes by words only. preparing: the model or some
 * vectors aren't there yet, and those texts are found by words until they are.
 */
export interface IndexStatus {
  state: "off" | "preparing" | "ready" | "failed";
  done: number;
  total: number;
}

interface Chunk {
  knowledgeId: string;
  title: string;
  text: string;
  priority: number;
  counts: Map<string, number>;
  length: number;
  /** Identifies the text in the table of vectors. */
  hash: string;
  vector?: Float32Array;
}

const CHUNK_SIZE = 1200;
const SHORT = 150;
const RETRY_MS = 5 * 60_000;

// Uzbek is written in Latin and in Cyrillic, and shares many words with Russian (бюджет, budjet).
// Writing everything in one alphabet lets them match.
const LATIN: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", ғ: "g", д: "d", е: "e", ё: "yo", ж: "j", з: "z", и: "i", й: "y", к: "k", қ: "q",
  л: "l", м: "m", н: "n", о: "o", ў: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "x", ҳ: "h", ц: "s",
  ч: "ç", ш: "ş", щ: "ş", ъ: "", ы: "i", ь: "", э: "e", ю: "yu", я: "ya", ö: "o", ğ: "g",
};

/** Lower case, one alphabet, and one spelling for the variants of Uzbek Latin (oʻ/o'/ö, sh/ş, ch/ç). */
export function simplify(text: string): string {
  return text
    .toLowerCase()
    .replace(/['’‘ʻʼ`]/g, "")
    .replace(/(?<![\p{L}])е|(?<=[аеёиоуўэюяъь])е/gu, "ye")
    .replace(/[а-яёўқғҳöğ]/g, (letter) => LATIN[letter])
    .replaceAll("sh", "ş")
    .replaceAll("ch", "ç")
    .replaceAll("ts", "s")
    // byudjet and budjet, oktyabr and oktabr.
    .replace(/(?<=[bcdfghjklmnpqrstvxzçş])y(?=[aou])/g, "")
    // 1 250 000 and 1,250,000 are the same number.
    .replace(/(?<=\d)[ \u00a0,](?=\d{3}(?!\d))/g, "");
}

const words = (text: string): string[] => simplify(text).match(/[\p{L}\p{N}]+/gu) ?? [];

const STOPWORDS = new Set(
  words(`the an is are was were be to of in on for and or it this that what which who how do does did can i you we my our your me with at by from as if about there
  и в во на не что как это по с со к у за из от до для или а но мы вы я он она они наш ваш мой какой какая какие каков сколько когда где есть ли был была было были
  va bu shu bilan uchun qanday qancha qaysi nima men siz biz ham yoki esa edi bor necha qachon qayerda haqida mening bizning`),
);

/**
 * Shortens each word to a stem. Russian and Uzbek put their endings at the end of
 * the word, so a fixed prefix is a workable stemmer for all three languages.
 */
export function tokenize(text: string): string[] {
  return words(text)
    .filter((word) => (word.length > 1 || /\d/.test(word)) && !STOPWORDS.has(word))
    .map((word) => (/\d/.test(word) ? word : word.slice(0, 5)));
}

export interface Piece {
  /** The headings the text stands under, for example "Report for September > Costs". */
  context: string;
  text: string;
}

/** Without markup, a heading is a short line that is neither a sentence, a list item nor a value. */
const looksLikeHeading = (line: string) =>
  line.length <= 100 && /\p{L}/u.test(line) && !/[.!?;,]$|:\s*\S| \| |^[-–•*]\s/u.test(line);

/** Finds the headings a paragraph starts with. Level 1 is the title of the document. */
function headingsOf(lines: string[], marked: boolean, isTitle: boolean): { level: number; text: string }[] {
  if (marked) {
    const [, marks, text] = /^(#{1,6})\s+(.+)$/.exec(lines[0] ?? "") ?? [];
    return marks ? [{ level: marks.length, text }] : [];
  }
  const end = lines.findIndex((line) => !looksLikeHeading(line));
  // Nothing but short lines is a list, unless there is only one.
  const count = end < 0 ? Number(lines.length === 1) : end;
  return count > 0 && count <= 3 ? [{ level: isTitle ? 1 : 2, text: lines.slice(0, count).join(" > ") }] : [];
}

/**
 * Splits on paragraphs, then lines, then length, so table rows stay whole. Each
 * piece keeps its headings, because a figure means little without its period.
 */
export function chunkText(document: string, size = CHUNK_SIZE): Piece[] {
  const marked = /^#{1,6}\s/m.test(document);
  const paragraphs = document
    .replaceAll("\r\n", "\n")
    .replace(/\n(?=#{1,6}\s)/g, "\n\n")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.split("\n").map((line) => line.trim()).filter(Boolean))
    .filter((lines) => lines.length);

  const pieces: Piece[] = [];
  let headings: { level: number; text: string }[] = [];
  let current: Piece = { context: "", text: "" };
  const add = (text: string) => {
    if (current.text && current.text.length + text.length + 1 > size) {
      pieces.push(current);
      current = { context: "", text: "" };
    }
    if (current.text) current.text += `\n${text}`;
    else current = { context: headings.map((h) => h.text).join(" > "), text };
  };

  paragraphs.forEach((lines, i) => {
    // The first line is the title if another heading follows it directly.
    const isTitle = i === 0 && lines.length === 1 && headingsOf(paragraphs[1] ?? [], marked, false).length > 0;
    const found = headingsOf(lines, marked, isTitle);
    if (found.length) {
      headings = headings.filter((h) => h.level < found[0].level);
      // A new section starts a new piece: the meaning of a mixed one is blurred. Very short ones stay together.
      if (current.text.length > SHORT) {
        pieces.push(current);
        current = { context: "", text: "" };
      }
      if (marked) lines = [found[0].text, ...lines.slice(1)];
    }
    const paragraph = lines.join("\n");
    for (const part of paragraph.length > size ? lines : [paragraph]) {
      for (let at = 0; at < part.length; at += size) {
        add(part.slice(at, at + size));
        if (found.length && !headings.includes(found[0])) headings = [...headings, found[0]];
      }
    }
  });
  if (current.text) pieces.push(current);
  return pieces;
}

const dot = (a: Float32Array, b: Float32Array) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
};

export class KnowledgeIndex {
  private cache = new Map<string, Chunk[]>();
  private db: Db;
  private embedder?: Embedder;
  private queue = new Set<string>();
  private working = false;
  private modelReady = false;
  private failed = false;

  /** Without an embedder the search goes by words only. */
  constructor(db: Db, embedder?: Embedder) {
    this.db = db;
    this.embedder = embedder;
  }

  /** Loads the model and prepares everything that has no vectors yet, in the background. */
  start() {
    if (!this.embedder) return;
    this.db.run("DELETE FROM vectors WHERE model != ?", this.embedder.model);
    for (const { id } of this.db.all<{ id: string }>("SELECT id FROM assistants")) this.queue.add(id);
    void this.work();
  }

  /** Call after any change to an assistant's knowledge. */
  invalidate(assistantId: string) {
    this.cache.delete(assistantId);
    if (!this.embedder) return;
    this.queue.add(assistantId);
    void this.work();
  }

  status(assistantId: string): IndexStatus {
    if (!this.embedder) return { state: "off", done: 0, total: 0 };
    const chunks = this.chunks(assistantId);
    const done = chunks.filter((c) => c.vector).length;
    const ready = this.modelReady && done === chunks.length;
    return { state: ready ? "ready" : this.failed ? "failed" : "preparing", done, total: chunks.length };
  }

  /** True when a question finds texts in other languages and other words. */
  byMeaning(assistantId: string): boolean {
    return this.status(assistantId).state === "ready";
  }

  private async work() {
    if (this.working || !this.embedder) return;
    this.working = true;
    try {
      // Loads the model now, so that the first question doesn't wait for it.
      if (!this.modelReady) await this.embedder.embed(".");
      this.modelReady = true;
      for (const id of this.queue) {
        this.queue.delete(id);
        await this.prepare(id, this.embedder);
      }
      this.failed = false;
    } catch (error) {
      if (!this.failed) console.error("Search by meaning is not available, so the search goes by words:", error);
      this.failed = true;
      setTimeout(() => this.start(), RETRY_MS).unref();
    } finally {
      this.working = false;
    }
  }

  private async prepare(assistantId: string, embedder: Embedder) {
    const chunks = this.chunks(assistantId);
    for (const chunk of chunks) {
      if (chunk.vector) continue;
      // One at a time: more are no faster, and a visitor's question would wait for all of them.
      const vector = await embedder.embed(`${chunk.title}\n${chunk.text}`);
      chunk.vector = vector;
      // The entry may have been deleted in the meantime.
      this.db.run(
        `INSERT OR REPLACE INTO vectors (knowledge_id, hash, model, vector)
         SELECT id, ?, ?, ? FROM knowledge WHERE id = ?`,
        chunk.hash,
        embedder.model,
        new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength),
        chunk.knowledgeId,
      );
      // The knowledge has changed, and that change is next in the queue.
      if (this.cache.get(assistantId) !== chunks) return;
    }
    const current = new Set(chunks.map((c) => `${c.knowledgeId} ${c.hash}`));
    for (const row of this.vectors(assistantId)) {
      if (!current.has(`${row.knowledge_id} ${row.hash}`)) {
        this.db.run("DELETE FROM vectors WHERE knowledge_id = ? AND hash = ?", row.knowledge_id, row.hash);
      }
    }
  }

  private published(assistantId: string) {
    return this.db.all<Knowledge>(
      "SELECT * FROM knowledge WHERE assistant_id = ? AND status = 'published'",
      assistantId,
    );
  }

  private vectors(assistantId: string) {
    return this.db.all<{ knowledge_id: string; hash: string; vector: Uint8Array }>(
      `SELECT v.knowledge_id, v.hash, v.vector FROM vectors v JOIN knowledge k ON k.id = v.knowledge_id
       WHERE k.assistant_id = ? AND k.status = 'published'`,
      assistantId,
    );
  }

  private chunks(assistantId: string): Chunk[] {
    const cached = this.cache.get(assistantId);
    if (cached) return cached;
    const vectors = new Map(
      (this.embedder ? this.vectors(assistantId) : []).map((row) => [
        `${row.knowledge_id} ${row.hash}`,
        // Copied, because the bytes from the database may not start at a multiple of four.
        new Float32Array(row.vector.slice().buffer),
      ]),
    );
    const chunks = this.published(assistantId).flatMap((entry) =>
      chunkText(entry.content).map(({ context, text: piece }) => {
        const text = context ? `${context}\n${piece}` : piece;
        const tokens = tokenize(`${entry.title} ${text}`);
        const counts = new Map<string, number>();
        for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
        const hash = createHash("sha256").update(`${entry.title}\n${text}`).digest("base64url");
        return {
          knowledgeId: entry.id,
          title: entry.title,
          text,
          priority: entry.priority,
          counts,
          length: tokens.length,
          hash,
          vector: vectors.get(`${entry.id} ${hash}`),
        };
      }),
    );
    this.cache.set(assistantId, chunks);
    return chunks;
  }

  /** An "exact answer" entry whose question is the same as the visitor's. */
  exactAnswer(assistantId: string, question: string): Knowledge | undefined {
    const normal = (text: string) => words(text).join(" ");
    const wanted = normal(question);
    if (!wanted) return undefined;
    return this.published(assistantId)
      .filter((entry) => entry.kind === "qa" && normal(entry.title) === wanted)
      .sort((a, b) => b.priority - a.priority)[0];
  }

  private async embedQuery(query: string): Promise<Float32Array | undefined> {
    if (!this.embedder || !this.modelReady) return undefined;
    try {
      return await this.embedder.embed(query);
    } catch (error) {
      console.error("This question was searched by words only:", error);
      return undefined;
    }
  }

  /** Ranks by words (BM25) and by meaning together, with a small boost for priority. */
  async search(assistantId: string, query: string, limit = 6): Promise<Passage[]> {
    const meaning = await this.embedQuery(query);
    const chunks = this.chunks(assistantId);
    const terms = [...new Set(tokenize(query))];
    if (!chunks.length || (!terms.length && !meaning)) return [];

    const averageLength = chunks.reduce((sum, c) => sum + c.length, 0) / chunks.length || 1;
    const idf = new Map(
      terms.map((term) => {
        const containing = chunks.filter((c) => c.counts.has(term)).length;
        return [term, Math.log(1 + (chunks.length - containing + 0.5) / (containing + 0.5))];
      }),
    );
    const totalIdf = [...idf.values()].reduce((a, b) => a + b, 0) || 1;
    const similarity = chunks.map((c) => (meaning && c.vector ? dot(meaning, c.vector) : undefined));
    const known = similarity.filter((s) => s !== undefined);
    const highest = Math.max(...known);
    const lowest = Math.min(...known);

    return chunks
      .map((chunk, i) => {
        let words = 0;
        let found = 0;
        for (const term of terms) {
          const count = chunk.counts.get(term);
          if (!count) continue;
          const weight = idf.get(term)!;
          found += weight;
          words +=
            (weight * count) / (count + 1.2 * (0.25 + (0.75 * chunk.length) / averageLength));
        }
        // Both parts run from 0 to 1 and count the same. tests/search shows that other weights do no better.
        const s = similarity[i];
        const close = s === undefined ? 0 : highest > lowest ? (s - lowest) / (highest - lowest) : 1;
        return {
          knowledgeId: chunk.knowledgeId,
          title: chunk.title,
          text: chunk.text,
          score: (words / totalIdf + close) * (1 + 0.1 * (chunk.priority - 1)),
          coverage: found / totalIdf,
          similarity: s,
        };
      })
      .filter((passage) => passage.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
