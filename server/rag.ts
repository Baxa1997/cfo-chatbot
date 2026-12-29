import type { Db, Knowledge } from "./db.ts";

export interface Passage {
  knowledgeId: string;
  title: string;
  text: string;
  score: number;
  /** Share (0-1) of the question's informative words found in the passage. */
  coverage: number;
}

interface Chunk {
  knowledgeId: string;
  title: string;
  text: string;
  priority: number;
  counts: Map<string, number>;
  length: number;
}

const CHUNK_SIZE = 1200;

const STOPWORDS = new Set(
  `the an is are was were be to of in on for and or it this that what which who how do does did can i you we my our your me with at by from as if about there
  и в во на не что как это по с со к у за из от до для или а но мы вы я он она они наш ваш мой какой какая какие каков сколько когда где есть ли был была было были
  va bu shu bilan uchun qanday qancha qaysi nima men siz biz ham yoki esa edi bor necha qachon qayerda haqida mening bizning`
    .split(/\s+/),
);

/**
 * Normalises the spelling variants of Uzbek Latin (oʻ/o'/ö, sh/ş, ch/ç), so that
 * a question matches whichever one the document uses, then shortens each word to
 * a stem. Russian and Uzbek put their endings at the end of the word, so a fixed
 * prefix is a workable stemmer for all three languages.
 */
export function tokenize(text: string): string[] {
  const clean = text
    .toLowerCase()
    .replaceAll("ş", "sh")
    .replaceAll("ç", "ch")
    .replaceAll("ö", "o")
    .replaceAll("ğ", "g")
    .replaceAll("ё", "е")
    .replace(/['’‘ʻʼ`]/g, "")
    // 1 250 000 and 1,250,000 are the same number.
    .replace(/(?<=\d)[ \u00a0,](?=\d{3}(?!\d))/g, "");
  return (clean.match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((word) => (word.length > 1 || /\d/.test(word)) && !STOPWORDS.has(word))
    .map((word) => (/\d/.test(word) ? word : word.slice(0, 5)));
}

/** Splits on paragraphs, then lines, then length, so table rows stay whole. */
export function chunkText(text: string, size = CHUNK_SIZE): string[] {
  const pieces = text
    .replaceAll("\r\n", "\n")
    .split(/\n\s*\n/)
    .flatMap((paragraph) => (paragraph.length > size ? paragraph.split("\n") : [paragraph]))
    .flatMap((line) => {
      const parts: string[] = [];
      for (let i = 0; i < line.length; i += size) parts.push(line.slice(i, i + size));
      return parts;
    })
    .map((piece) => piece.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (current && current.length + piece.length + 1 > size) {
      chunks.push(current);
      current = "";
    }
    current = current ? `${current}\n${piece}` : piece;
  }
  if (current) chunks.push(current);
  return chunks;
}

export class KnowledgeIndex {
  private cache = new Map<string, Chunk[]>();
  private db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  /** Call after any change to an assistant's knowledge. */
  invalidate(assistantId: string) {
    this.cache.delete(assistantId);
  }

  private published(assistantId: string) {
    return this.db.all<Knowledge>(
      "SELECT * FROM knowledge WHERE assistant_id = ? AND status = 'published'",
      assistantId,
    );
  }

  private chunks(assistantId: string): Chunk[] {
    const cached = this.cache.get(assistantId);
    if (cached) return cached;
    const chunks = this.published(assistantId).flatMap((entry) =>
      chunkText(entry.content).map((text) => {
        const tokens = tokenize(`${entry.title} ${text}`);
        const counts = new Map<string, number>();
        for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
        return {
          knowledgeId: entry.id,
          title: entry.title,
          text,
          priority: entry.priority,
          counts,
          length: tokens.length,
        };
      }),
    );
    this.cache.set(assistantId, chunks);
    return chunks;
  }

  /** An "exact answer" entry whose question is the same as the visitor's. */
  exactAnswer(assistantId: string, question: string): Knowledge | undefined {
    const normal = (text: string) =>
      (text.toLowerCase().replace(/['’‘ʻʼ`]/g, "").match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
    const wanted = normal(question);
    if (!wanted) return undefined;
    return this.published(assistantId)
      .filter((entry) => entry.kind === "qa" && normal(entry.title) === wanted)
      .sort((a, b) => b.priority - a.priority)[0];
  }

  /** BM25 ranking, with a small boost for priority. */
  search(assistantId: string, query: string, limit = 6): Passage[] {
    const chunks = this.chunks(assistantId);
    const terms = [...new Set(tokenize(query))];
    if (!chunks.length || !terms.length) return [];

    const averageLength = chunks.reduce((sum, c) => sum + c.length, 0) / chunks.length || 1;
    const idf = new Map(
      terms.map((term) => {
        const containing = chunks.filter((c) => c.counts.has(term)).length;
        return [term, Math.log(1 + (chunks.length - containing + 0.5) / (containing + 0.5))];
      }),
    );
    const totalIdf = [...idf.values()].reduce((a, b) => a + b, 0) || 1;

    return chunks
      .map((chunk) => {
        let score = 0;
        let found = 0;
        for (const term of terms) {
          const count = chunk.counts.get(term);
          if (!count) continue;
          const weight = idf.get(term)!;
          found += weight;
          score +=
            (weight * count * 2.2) /
            (count + 1.2 * (0.25 + (0.75 * chunk.length) / averageLength));
        }
        return {
          knowledgeId: chunk.knowledgeId,
          title: chunk.title,
          text: chunk.text,
          score: score * (1 + 0.1 * (chunk.priority - 1)),
          coverage: found / totalIdf,
        };
      })
      .filter((passage) => passage.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }
}
