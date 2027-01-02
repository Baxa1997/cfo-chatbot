/** What the server gives (backend/cfo_chatbot). Columns that say yes or no are 1 or 0, as in the database. */

export type Lang = "uz" | "ru" | "en";

export interface CurrentUser {
  name: string;
  role: "owner" | StaffMember["role"];
}

export interface Assistant {
  id: string;
  name: string;
  public_key: string;
  description: string;
  instructions: string;
  welcome: string;
  color: string;
  default_lang: Lang;
  allowed_origins: string;
  leads_enabled: number;
  onboarded: number;
  is_sample: number;
  created_at: string;
}

export interface Knowledge {
  id: string;
  assistant_id: string;
  kind: "text" | "file" | "qa" | "site";
  title: string;
  content: string;
  source: string;
  priority: number;
  status: "draft" | "published";
  updated_at: string;
}

export type KnowledgeSummary = Omit<Knowledge, "content"> & { size: number; preview: string };

/**
 * off: no model, so the search goes by words only. preparing: the model or some
 * vectors aren't there yet, and those texts are found by words until they are.
 */
export interface IndexStatus {
  state: "off" | "preparing" | "ready" | "failed";
  done: number;
  total: number;
}

export interface Conversation {
  id: string;
  assistant_id: string;
  visitor: string;
  lang: Lang;
  mode: "ai" | "operator";
  needs_operator: number;
  unread: number;
  page_url: string;
  created_at: string;
  updated_at: string;
}

export type ConversationSummary = Conversation & { last_message: string | null };

export interface ThreadMessage {
  id: number;
  conversation_id: string;
  role: "user" | "assistant" | "operator";
  content: string;
  answered: number | null;
  sources: string[];
  created_at: string;
}

export interface Lead {
  id: string;
  assistant_id: string;
  conversation_id: string | null;
  name: string;
  contact: string;
  request: string;
  status: "new" | "reviewed" | "incomplete";
  created_at: string;
}

export interface Overview {
  conversations: number;
  replies: number;
  answered: number;
  waiting: number;
  newLeads: number;
  daily: { date: string; count: number }[];
  unanswered: { id: number; question: string; conversation_id: string; created_at: string }[];
}

export interface TelegramUser {
  id: string;
  assistant_id: string;
  chat_id: number;
  name: string;
  username: string;
  lang: Lang;
  status: "pending" | "approved" | "blocked";
  /** Gets a message when a conversation needs an operator. */
  notify: number;
  conversation_id: string | null;
  created_at: string;
}

export type TelegramStatus =
  | { connected: false }
  | { connected: true; username: string; access: "approval" | "open"; error: string; users: TelegramUser[] };

export type CfoStatus =
  | { connected: false }
  | { connected: true; syncedAt: string; error: string; articles: number; apis: string[] };

/** Someone who signs in with a login of their own. */
export interface StaffMember {
  id: string;
  name: string;
  login: string;
  /** An operator answers conversations. A manager can change everything in the project as well. */
  role: "operator" | "manager";
  /** Ids of the projects they work in. */
  projects: string[];
  created_at: string;
}

export interface TestRun {
  id: number;
  assistant_id: string;
  total: number;
  done: number;
  passed: number;
  started_at: string;
  /** Empty while it runs. */
  finished_at: string;
}

/** A question to check an assistant with. */
export interface TestSummary {
  id: string;
  question: string;
  /** What the right answer says. May be empty. */
  expected: string;
  /** 0 if the documents don't cover it, and the assistant has to say so. */
  known: number;
  /** Undefined until it has been checked. */
  result?: {
    status: "passed" | "failed" | "unchecked";
    /** Why, when it is one of the fixed reasons (see backend/cfo_chatbot/evals.py). */
    code: string;
    /** Why, in the words of the AI that compared the answers. */
    note: string;
    answer: string;
    sources: string[];
  };
  /** It passed the time before, and doesn't now. */
  worse: boolean;
}

export interface TestStatus {
  limit: number;
  live: boolean;
  search: IndexStatus;
  /** The latest first. */
  runs: TestRun[];
  questions: TestSummary[];
}
