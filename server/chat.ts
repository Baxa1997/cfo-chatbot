import { randomUUID } from "node:crypto";
import type { Answer, Responder, Task } from "./ai.ts";
import { now, type Assistant, type Conversation, type Db, type Lang, type Message } from "./db.ts";

const HISTORY_LENGTH = 20;

export interface Incoming {
  conversationId?: string;
  text: string;
  lang: Lang;
  /** The person's name, when the channel knows it. */
  visitor?: string;
  page?: string;
  pageContext?: string;
  tasks?: Task[];
  /** Called with the id of a new conversation before the answer is written. */
  onStart?: (conversationId: string) => void;
}

/** Handles a user's message the same way for every channel. */
export class Chat {
  /** Called when a conversation starts waiting for an operator. */
  onNeedsOperator?: (assistant: Assistant, conversation: Conversation, question: string) => void;
  private db: Db;
  private responder: Responder;

  constructor(db: Db, responder: Responder) {
    this.db = db;
    this.responder = responder;
  }

  find(assistant: Assistant, id: string) {
    return this.db.get<Conversation>(
      "SELECT * FROM conversations WHERE id = ? AND assistant_id = ?",
      id,
      assistant.id,
    );
  }

  /** Stores the message and the reply; returns both, in order, with what the AI said about its answer. */
  async receive(assistant: Assistant, input: Incoming) {
    const { db } = this;
    let conversation = input.conversationId ? this.find(assistant, input.conversationId) : undefined;
    if (!conversation) {
      const id = randomUUID();
      db.insert("conversations", {
        id,
        assistant_id: assistant.id,
        visitor: input.visitor || `#${id.slice(0, 4).toUpperCase()}`,
        lang: input.lang,
        page_url: input.page ?? "",
        created_at: now(),
        updated_at: now(),
      });
      conversation = this.find(assistant, id)!;
      input.onStart?.(id);
    }
    const { id } = conversation;

    const history = db
      .all<Message>(
        "SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?",
        id,
        HISTORY_LENGTH,
      )
      .reverse();
    const question = db.addMessage(id, "user", input.text);
    db.update("conversations", id, { unread: 1, updated_at: now(), lang: input.lang });

    let given: Answer | undefined;
    // While an operator has the conversation, the AI stays out of it.
    if (conversation.mode === "ai") {
      const answer = await this.responder.answer({
        assistant,
        text: input.text,
        lang: input.lang,
        history,
        pageContext: input.pageContext,
        tasks: input.tasks,
      });
      // An operator may have taken over while the answer was being written.
      const current = this.find(assistant, id);
      if (current?.mode === "ai") {
        given = answer;
        db.addMessage(id, "assistant", answer.text, {
          answered: answer.answered,
          sources: answer.sources,
        });
        db.update("conversations", id, {
          updated_at: now(),
          needs_operator: Number(answer.needsOperator || Boolean(current.needs_operator)),
        });
        if (answer.needsOperator && !current.needs_operator) {
          this.onNeedsOperator?.(assistant, current, input.text);
        }
      }
    }

    const messages = db.all<Message>(
      "SELECT * FROM messages WHERE conversation_id = ? AND id >= ? ORDER BY id",
      id,
      question.id,
    );
    return { conversationId: id, messages, answer: given };
  }
}
