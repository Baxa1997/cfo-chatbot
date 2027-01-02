import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { KNOWLEDGE_LIMIT, now, type Db, type Lang } from "./db.ts";
import { htmlToText } from "./ingest.ts";
import type { KnowledgeIndex } from "./rag.ts";

/** The message is a code that the dashboard translates. */
export class CfoError extends Error {}

/** An article of the CFO Knowledge Base, as the app's chat lists it under an answer. */
export interface CfoArticle {
  id: string;
  title: string;
  summary: string;
  section: string;
}

const APIS = ["https://api.cfo.uz", "https://api-main.cfo.uz", "https://api-demo.cfo.uz", "https://api-dev.cfo.uz"];
const KNOWLEDGE_API = "https://api-main.cfo.uz";
const LANGS: Lang[] = ["uz", "ru", "en"];
const SYNC_MS = 60 * 60_000;
const TRUST_MS = 10 * 60_000;
const TRUSTED_LIMIT = 5000;
const TIMEOUT_MS = 20_000;

const str = z.string().nullish().transform((value) => value?.trim() ?? "");
const texts = {
  title_uz: str, title_ru: str, title_en: str,
  summary_uz: str, summary_ru: str, summary_en: str,
  content_uz: str, content_ru: str, content_en: str,
};
type Node = { id: string; published: boolean; children?: Node[] | null } & Record<keyof typeof texts, string>;
const nodeSchema = z.object({
  id: z.union([z.number(), z.string()]).transform(String),
  published: z.boolean().default(true),
  ...texts,
  get children(): z.ZodType<Node[] | null | undefined> {
    return z.array(nodeSchema).nullish();
  },
});
const treeSchema = z.object({ results: z.array(nodeSchema) });

interface Entry extends Omit<CfoArticle, "id"> {
  articleId: string;
  lang: Lang;
  content: string;
}

/** The first level holds sections; everything below it is an article. Drafts come along, and are left out here. */
export function readArticles(tree: unknown): Entry[] {
  const read = (node: Node, section: Node): Entry[] => [
    ...(node.published
      ? LANGS.flatMap((lang) => {
          const content = htmlToText(node[`content_${lang}`]);
          const title = node[`title_${lang}`];
          if (!content || !title) return [];
          const summary = htmlToText(node[`summary_${lang}`]);
          return [{ articleId: node.id, lang, title, summary, section: section[`title_${lang}`], content }];
        })
      : []),
    ...(node.children ?? []).flatMap((child) => read(child, section)),
  ];
  return treeSchema
    .parse(tree)
    .results.filter((section) => section.published)
    .flatMap((section) => (section.children ?? []).flatMap((node) => read(node, section)));
}

interface Options {
  /** The CFO APIs a person's token may be checked with. It is never sent anywhere else. */
  apis?: string;
  knowledgeApi?: string;
}

/** Lets the CFO.uz web app use an assistant as the backend of its own chat. */
export class Cfo {
  readonly apis: string[];
  private knowledgeApi: string;
  private db: Db;
  private index: KnowledgeIndex;
  /** People whose token was checked lately. In memory only, and by a hash of the token. */
  private trusted = new Map<string, { person: string; until: number }>();
  private syncing = new Map<string, Promise<void>>();

  constructor(db: Db, index: KnowledgeIndex, options: Options = {}) {
    this.db = db;
    this.index = index;
    const list = (options.apis ?? "").split(/[\s,]+/).filter(Boolean);
    this.apis = (list.length ? list : APIS).map((api) => api.replace(/\/+$/, ""));
    this.knowledgeApi = (options.knowledgeApi || KNOWLEDGE_API).replace(/\/+$/, "");
  }

  /** Staff edit the articles in CFO.uz, so the copies are renewed every hour. */
  start() {
    const all = () => {
      for (const { assistant_id } of this.db.all<{ assistant_id: string }>("SELECT assistant_id FROM cfo_apps")) {
        void this.sync(assistant_id);
      }
    };
    all();
    setInterval(all, SYNC_MS).unref();
  }

  status(assistantId: string) {
    const app = this.db.get<{ synced_at: string; error: string }>(
      "SELECT synced_at, error FROM cfo_apps WHERE assistant_id = ?",
      assistantId,
    );
    if (!app) return { connected: false as const };
    const { articles } = this.db.get<{ articles: number }>(
      `SELECT COUNT(DISTINCT a.article_id) articles FROM cfo_articles a JOIN knowledge k ON k.id = a.knowledge_id
       WHERE k.assistant_id = ?`,
      assistantId,
    )!;
    return { connected: true as const, syncedAt: app.synced_at, error: app.error, articles, apis: this.apis };
  }

  connected(assistantId: string): boolean {
    return Boolean(this.db.get("SELECT 1 FROM cfo_apps WHERE assistant_id = ?", assistantId));
  }

  async connect(assistantId: string) {
    this.db.run("INSERT OR IGNORE INTO cfo_apps (assistant_id) VALUES (?)", assistantId);
    await this.sync(assistantId);
  }

  /** Takes the copied articles away too. Everything else in the knowledge base stays. */
  disconnect(assistantId: string) {
    this.db.run(
      `DELETE FROM knowledge WHERE assistant_id = ? AND id IN (SELECT knowledge_id FROM cfo_articles)`,
      assistantId,
    );
    this.db.run("DELETE FROM cfo_apps WHERE assistant_id = ?", assistantId);
    this.index.invalidate(assistantId);
  }

  /** Copies the Knowledge Base. A failure is kept for the dashboard, and the earlier copies stay in use. */
  sync(assistantId: string): Promise<void> {
    const running = this.syncing.get(assistantId);
    if (running) return running;
    const job = this.copy(assistantId)
      .then(
        () => this.db.run("UPDATE cfo_apps SET synced_at = ?, error = '' WHERE assistant_id = ?", now(), assistantId),
        (error) => {
          if (!(error instanceof CfoError)) console.error("The CFO Knowledge Base could not be copied:", error);
          const code = error instanceof CfoError ? error.message : "cfo_knowledge";
          this.db.run("UPDATE cfo_apps SET error = ? WHERE assistant_id = ?", code, assistantId);
        },
      )
      .then(() => undefined)
      .finally(() => this.syncing.delete(assistantId));
    this.syncing.set(assistantId, job);
    return job;
  }

  private async copy(assistantId: string) {
    const { db } = this;
    // The same request that the app's own Knowledge Base page makes. It needs no login.
    const response = await fetch(
      `${this.knowledgeApi}/knowledge/nodes/tree/?page=1&page_size=10&published=true`,
      { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json" } },
    );
    if (!response.ok) throw new CfoError("cfo_knowledge");
    const entries = readArticles(await response.json());
    // More likely a fault on the other side than an emptied Knowledge Base.
    if (!entries.length) throw new CfoError("cfo_knowledge");
    // Disconnected, or deleted, while the articles were on their way.
    if (!this.connected(assistantId)) return;

    const text = (entry: Entry) => (entry.summary ? `${entry.summary}\n\n${entry.content}` : entry.content);
    const { used } = db.get<{ used: number }>(
      `SELECT COALESCE(SUM(LENGTH(content)), 0) used FROM knowledge
       WHERE assistant_id = ? AND id NOT IN (SELECT knowledge_id FROM cfo_articles)`,
      assistantId,
    )!;
    if (used + entries.reduce((sum, entry) => sum + text(entry).length, 0) > KNOWLEDGE_LIMIT) {
      throw new CfoError("knowledge_full");
    }

    const copies = new Map(
      db
        .all<{ id: string; title: string; content: string; article_id: string; lang: Lang }>(
          `SELECT k.id, k.title, k.content, a.article_id, a.lang FROM knowledge k
           JOIN cfo_articles a ON a.knowledge_id = k.id WHERE k.assistant_id = ?`,
          assistantId,
        )
        .map((copy) => [`${copy.article_id} ${copy.lang}`, copy]),
    );
    let changed = false;
    db.transaction(() => {
      for (const entry of entries) {
        const key = `${entry.articleId} ${entry.lang}`;
        const copy = copies.get(key);
        copies.delete(key);
        const content = text(entry);
        const id = copy?.id ?? randomUUID();
        if (!copy) {
          db.insert("knowledge", {
            id, assistant_id: assistantId, kind: "site", title: entry.title, content,
            source: this.knowledgeApi, status: "published", updated_at: now(),
          });
        } else if (copy.title !== entry.title || copy.content !== content) {
          // Priority and status stay as they were set in the dashboard.
          db.update("knowledge", id, { title: entry.title, content, updated_at: now() });
        }
        changed ||= !copy || copy.title !== entry.title || copy.content !== content;
        db.run(
          `INSERT OR REPLACE INTO cfo_articles (knowledge_id, article_id, lang, summary, section) VALUES (?, ?, ?, ?, ?)`,
          id, entry.articleId, entry.lang, entry.summary, entry.section,
        );
      }
      // What is left is no longer in the Knowledge Base.
      for (const { id } of copies.values()) {
        db.run("DELETE FROM knowledge WHERE id = ?", id);
        changed = true;
      }
    });
    if (changed) this.index.invalidate(assistantId);
  }

  /** The articles that knowledge entries were copied from, named in the person's language. */
  articles(knowledgeIds: string[], lang: Lang, limit = 4): CfoArticle[] {
    const found = new Map<string, CfoArticle>();
    for (const knowledgeId of knowledgeIds) {
      const article = this.db.get<CfoArticle>(
        `SELECT a.article_id id, k.title, a.summary, a.section FROM cfo_articles source
         JOIN knowledge own ON own.id = source.knowledge_id
         JOIN cfo_articles a ON a.article_id = source.article_id
         JOIN knowledge k ON k.id = a.knowledge_id AND k.assistant_id = own.assistant_id
         WHERE source.knowledge_id = ? ORDER BY a.lang = ? DESC, a.lang = source.lang DESC LIMIT 1`,
        knowledgeId,
        lang,
      );
      if (article && found.size < limit) found.set(article.id, article);
    }
    return [...found.values()];
  }

  /** Whether the next check() would have to ask the CFO API. */
  known(token: string, api: string): boolean {
    return (this.trusted.get(this.hash(token, api))?.until ?? 0) > Date.now();
  }

  private hash(...parts: string[]) {
    return createHash("sha256").update(parts.join(" ")).digest("base64url");
  }

  /** Asks the CFO API whose token it is. Undefined if the API doesn't accept it; throws if it can't be asked. */
  async check(token: string, api: string): Promise<string | undefined> {
    if (!this.apis.includes(api)) throw new CfoError("cfo_api");
    const key = this.hash(token, api);
    if (this.known(token, api)) return this.trusted.get(key)!.person;

    const response = await fetch(`${api}/users/profile`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) return undefined;
    if (!response.ok) throw new Error(`The CFO API answered ${response.status}`);
    const profile = z
      .object({ id: z.union([z.string(), z.number()]).nullish(), tin: z.union([z.string(), z.number()]) })
      .safeParse(await response.json());
    if (!profile.success) return undefined;

    // Only to count a person's questions. Access tokens change every few minutes, a person doesn't.
    const person = this.hash(api, String(profile.data.id ?? ""), String(profile.data.tin));
    if (this.trusted.size >= TRUSTED_LIMIT) this.trusted.clear();
    this.trusted.set(key, { person, until: Date.now() + TRUST_MS });
    return person;
  }
}

/** A run of five digits or more: a TIN, a PINFL, a card, a phone number, an amount. */
const LONG_NUMBER = /\d(?:[\s.,-]?\d){4,}/g;

/** The app promises its users that long numbers are taken out before a question goes to the AI. */
export const maskNumbers = (text: string) => text.replace(LONG_NUMBER, "[number]");

/** Cuts at the end of a line or a sentence where it can. The app's chat shows 700 characters at most. */
export function shorten(text: string, max = 700): string {
  if (text.length <= max) return text;
  const part = text.slice(0, max - 1);
  const end = Math.max(part.lastIndexOf("\n"), part.search(/[.!?](?=\s[^.!?]*$)/) + 1);
  return end > max / 2 ? part.slice(0, end).trim() : `${part.trim()}…`;
}
