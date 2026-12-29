import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { RateLimiter } from "./auth.ts";
import type { Chat } from "./chat.ts";
import {
  now,
  type Assistant,
  type Conversation,
  type Db,
  type Lang,
  type TelegramBot,
  type TelegramUser,
} from "./db.ts";

/** The message is a code that the dashboard translates. It never holds the token. */
export class TelegramError extends Error {}

const TEXT = {
  uz: {
    welcome: "Salom! Moliyaviy ma'lumotlar bo'yicha savolingizni yozing.",
    pending: "Bu bot yopiq. So'rovingiz administratorga yuborildi, tasdiqlangach xabar beramiz.",
    approved: "Sizga ruxsat berildi. Savolingizni yozing.",
    textOnly: "Men faqat matnli xabarlarni tushunaman.",
    busy: "Xabarlar juda ko'p. Bir daqiqadan keyin yozing.",
    fresh: "Yangi suhbat boshlandi. Savolingizni yozing.",
    needsOperator: "Foydalanuvchiga operator kerak",
  },
  ru: {
    welcome: "Здравствуйте! Задайте вопрос о финансовых данных.",
    pending: "Это закрытый бот. Запрос отправлен администратору, мы напишем, когда доступ откроют.",
    approved: "Вам открыли доступ. Задайте свой вопрос.",
    textOnly: "Я понимаю только текстовые сообщения.",
    busy: "Слишком много сообщений. Напишите через минуту.",
    fresh: "Начат новый диалог. Задайте свой вопрос.",
    needsOperator: "Пользователю нужен оператор",
  },
  en: {
    welcome: "Hello! Ask a question about the financial data.",
    pending: "This bot is private. Your request went to the administrator, and we'll message you once it's approved.",
    approved: "You now have access. Ask your question.",
    textOnly: "I can only read text messages.",
    busy: "Too many messages. Try again in a minute.",
    fresh: "New conversation started. Ask your question.",
    needsOperator: "A user needs an operator",
  },
} satisfies Record<Lang, Record<string, string>>;

const updateSchema = z.object({
  update_id: z.number(),
  message: z
    .object({
      text: z.string().optional(),
      chat: z.object({ id: z.number(), type: z.string() }),
      from: z.object({
        first_name: z.string().default(""),
        last_name: z.string().default(""),
        username: z.string().default(""),
        language_code: z.string().default(""),
      }),
    })
    .optional(),
});
type TelegramMessage = NonNullable<z.infer<typeof updateSchema>["message"]>;

/** Telegram's limit is 4096 characters. Breaks at a line end where it can. */
export function splitMessage(text: string, max = 4096): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const lineEnd = rest.lastIndexOf("\n", max);
    const cut = lineEnd > max / 2 ? lineEnd : max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  return rest ? [...parts, rest] : parts;
}

interface Running {
  stop: AbortController;
  error: string;
  /** The last job of each chat, so one person's messages are answered in order. */
  queues: Map<number, Promise<void>>;
}

interface Options {
  apiUrl?: string;
  /** Used for links in notifications. */
  publicUrl?: string;
  retryMs?: number;
}

/** Runs one Telegram bot per assistant, using long polling. */
export class Telegram {
  private running = new Map<string, Running>();
  private messageLimit = new RateLimiter(20, 60_000);
  private noticeLimit = new RateLimiter(2, 60 * 60_000);
  private db: Db;
  private chat: Chat;
  private apiUrl: string;
  private publicUrl: string;
  private retryMs: number;

  constructor(db: Db, chat: Chat, options: Options = {}) {
    this.db = db;
    this.chat = chat;
    this.apiUrl = options.apiUrl || "https://api.telegram.org";
    this.publicUrl = options.publicUrl ?? "";
    this.retryMs = options.retryMs ?? 5000;
    chat.onNeedsOperator = (...args) => {
      this.notify(...args).catch((error) => console.error("Telegram notification failed:", error));
    };
  }

  startAll() {
    for (const { assistant_id } of this.db.all<TelegramBot>("SELECT * FROM telegram_bots")) {
      this.start(assistant_id);
    }
  }

  stopAll() {
    for (const id of [...this.running.keys()]) this.stop(id);
  }

  stop(assistantId: string) {
    this.running.get(assistantId)?.stop.abort();
    this.running.delete(assistantId);
  }

  private bot(assistantId: string) {
    return this.db.get<TelegramBot>("SELECT * FROM telegram_bots WHERE assistant_id = ?", assistantId);
  }

  /** What the dashboard may see: everything except the token. */
  status(assistantId: string) {
    const bot = this.bot(assistantId);
    if (!bot) return { connected: false as const };
    return {
      connected: true as const,
      username: bot.username,
      access: bot.access,
      error: this.running.get(assistantId)?.error ?? "",
      users: this.db.all<TelegramUser>(
        `SELECT * FROM telegram_users WHERE assistant_id = ?
         ORDER BY status = 'pending' DESC, created_at DESC`,
        assistantId,
      ),
    };
  }

  async connect(assistantId: string, token: string) {
    if (!/^\d+:[\w-]{30,}$/.test(token)) throw new TelegramError("telegram_token");
    const owner = this.db.get<TelegramBot>("SELECT * FROM telegram_bots WHERE token = ?", token);
    if (owner && owner.assistant_id !== assistantId) throw new TelegramError("telegram_in_use");
    const me = z.object({ username: z.string() }).parse(await this.call(token, "getMe"));
    // A webhook means that another program already answers for this bot.
    const hook = z.object({ url: z.string() }).parse(await this.call(token, "getWebhookInfo"));
    if (hook.url) throw new TelegramError("telegram_in_use");

    this.disconnect(assistantId);
    this.db.insert("telegram_bots", { assistant_id: assistantId, token, username: me.username });
    this.start(assistantId);
  }

  /** Keeps the list of people, so reconnecting doesn't lose who was approved. */
  disconnect(assistantId: string) {
    this.stop(assistantId);
    this.db.run("DELETE FROM telegram_bots WHERE assistant_id = ?", assistantId);
  }

  async setUser(user: TelegramUser, change: { status?: "approved" | "blocked"; notify?: boolean }) {
    const status = change.status ?? user.status;
    const notify = status === "approved" && (change.notify ?? Boolean(user.notify));
    this.db.update("telegram_users", user.id, { status, notify: Number(notify) });
    const bot = this.bot(user.assistant_id);
    if (bot && status === "approved" && user.status !== "approved") {
      // The approval stands even if this message can't be delivered.
      await this.send(bot.token, user.chat_id, TEXT[user.lang].approved).catch(() => {});
    }
  }

  /** Sends an operator's reply, if the conversation came from Telegram. */
  async deliver(conversationId: string, text: string) {
    const user = this.db.get<TelegramUser>(
      "SELECT * FROM telegram_users WHERE conversation_id = ?",
      conversationId,
    );
    if (!user) return;
    const bot = this.bot(user.assistant_id);
    if (!bot) throw new TelegramError("telegram_not_connected");
    await this.send(bot.token, user.chat_id, text);
  }

  private async notify(assistant: Assistant, conversation: Conversation, question: string) {
    const bot = this.bot(assistant.id);
    if (!bot) return;
    const users = this.db.all<TelegramUser>(
      "SELECT * FROM telegram_users WHERE assistant_id = ? AND notify = 1 AND status = 'approved'",
      assistant.id,
    );
    for (const user of users) {
      const text = [
        `${assistant.name}: ${TEXT[user.lang].needsOperator}`,
        `${conversation.visitor}: ${question}`,
        this.publicUrl && new URL(`/conversations/${conversation.id}`, this.publicUrl).href,
      ];
      await this.send(bot.token, user.chat_id, text.filter(Boolean).join("\n")).catch(
        (error: Error) => console.error("Telegram notification was not delivered:", error.message),
      );
    }
  }

  private async call(token: string, method: string, body: object = {}, signal?: AbortSignal) {
    let status = 0;
    let json: unknown;
    try {
      const response = await fetch(`${this.apiUrl}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.any([AbortSignal.timeout(40_000), ...(signal ? [signal] : [])]),
      });
      status = response.status;
      json = await response.json();
    } catch {
      // The original error can contain the address, and the address contains the token.
      throw new TelegramError("telegram_network");
    }
    const parsed = z.object({ ok: z.literal(true), result: z.unknown() }).safeParse(json);
    if (parsed.success) return parsed.data.result;
    if (status === 401 || status === 404) throw new TelegramError("telegram_token");
    if (status === 409) throw new TelegramError("telegram_in_use");
    if (status === 403) throw new TelegramError("telegram_blocked");
    throw new TelegramError("telegram_network");
  }

  private async send(token: string, chatId: number, text: string) {
    for (const part of splitMessage(text)) {
      await this.call(token, "sendMessage", { chat_id: chatId, text: part });
    }
  }

  private start(assistantId: string) {
    this.stop(assistantId);
    const bot = this.bot(assistantId);
    if (!bot) return;
    const running: Running = { stop: new AbortController(), error: "", queues: new Map() };
    this.running.set(assistantId, running);
    void this.poll(bot, running);
  }

  private async poll({ assistant_id, token }: TelegramBot, running: Running) {
    const { signal } = running.stop;
    let offset = 0;
    while (!signal.aborted) {
      try {
        const updates = z.array(z.unknown()).parse(
          await this.call(token, "getUpdates", { offset, timeout: 25, allowed_updates: ["message"] }, signal),
        );
        running.error = "";
        for (const raw of updates) {
          const { update_id } = z.object({ update_id: z.number() }).parse(raw);
          offset = Math.max(offset, update_id + 1);
          const message = updateSchema.safeParse(raw).data?.message;
          // Private chats only: in a group, everyone would see the answers.
          if (message?.chat.type === "private") {
            this.enqueue(running, message, () => this.handle(assistant_id, token, message, signal));
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        const code = error instanceof TelegramError ? error.message : "telegram_network";
        if (code !== running.error) console.error(`Telegram bot stopped receiving messages: ${code}`);
        running.error = code;
        // A revoked token won't start working again.
        if (code === "telegram_token") return;
        await sleep(this.retryMs, undefined, { signal }).catch(() => {});
      }
    }
  }

  private enqueue(running: Running, message: TelegramMessage, job: () => Promise<void>) {
    const { id } = message.chat;
    const done = (running.queues.get(id) ?? Promise.resolve()).then(job).catch((error: unknown) => {
      console.error("Telegram message failed:", error instanceof TelegramError ? error.message : error);
    });
    running.queues.set(id, done);
    void done.then(() => {
      if (running.queues.get(id) === done) running.queues.delete(id);
    });
  }

  private user(assistant: Assistant, { chat, from }: TelegramMessage): TelegramUser {
    const id = `${assistant.id}:${chat.id}`;
    const code = from.language_code.slice(0, 2);
    const profile = {
      name: `${from.first_name} ${from.last_name}`.trim().slice(0, 100),
      username: from.username,
      lang: code in TEXT ? code : assistant.default_lang,
    };
    if (this.db.get("SELECT id FROM telegram_users WHERE id = ?", id)) {
      this.db.update("telegram_users", id, profile);
    } else {
      this.db.insert("telegram_users", {
        ...profile,
        id,
        assistant_id: assistant.id,
        chat_id: chat.id,
        created_at: now(),
      });
    }
    return this.db.get<TelegramUser>("SELECT * FROM telegram_users WHERE id = ?", id)!;
  }

  private async handle(assistantId: string, token: string, message: TelegramMessage, signal: AbortSignal) {
    const assistant = this.db.get<Assistant>("SELECT * FROM assistants WHERE id = ?", assistantId);
    const bot = this.bot(assistantId);
    if (!assistant || !bot || signal.aborted) return;
    const user = this.user(assistant, message);
    const t = TEXT[user.lang];
    const say = (text: string) => this.send(token, user.chat_id, text);

    if (user.status === "blocked") return;
    if (user.status === "pending" && bot.access !== "open") {
      if (this.noticeLimit.allow(user.id)) await say(t.pending);
      return;
    }
    if (!this.messageLimit.allow(user.id)) {
      if (this.noticeLimit.allow(`busy:${user.id}`)) await say(t.busy);
      return;
    }
    const text = message.text?.trim();
    if (!text) return say(t.textOnly);
    if (/^\/start\b/.test(text)) return say(assistant.welcome || t.welcome);
    if (/^\/new\b/.test(text)) {
      this.db.update("telegram_users", user.id, { conversation_id: null });
      return say(t.fresh);
    }

    // Telegram shows "typing" for five seconds at a time.
    const typing = () =>
      void this.call(token, "sendChatAction", { chat_id: user.chat_id, action: "typing" }).catch(() => {});
    typing();
    const timer = setInterval(typing, 4500);
    try {
      const result = await this.chat.receive(assistant, {
        conversationId: user.conversation_id ?? undefined,
        text,
        lang: user.lang,
        visitor: user.name || user.username,
        page: user.username ? `https://t.me/${user.username}` : "",
        onStart: (id) => this.db.update("telegram_users", user.id, { conversation_id: id }),
      });
      // An operator's reply was already sent by deliver().
      for (const reply of result.messages.filter((m) => m.role === "assistant")) {
        await say(reply.content);
      }
    } finally {
      clearInterval(timer);
    }
  }
}
