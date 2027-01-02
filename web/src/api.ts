import { useCallback, useEffect, useRef, useState } from "react";
import type { User } from "../../server/auth.ts";
import type {
  Assistant, Conversation, Knowledge, Lead, Message, Staff, TelegramUser, TestRun,
} from "../../server/db.ts";
import type { TestSummary } from "../../server/evals.ts";
import type { IndexStatus } from "../../server/rag.ts";

export type { Assistant, Conversation, IndexStatus, Knowledge, Lead, TestSummary };
export type CurrentUser = Pick<User, "name" | "role">;
export type StaffMember = Omit<Staff, "password"> & { projects: string[] };
export type KnowledgeSummary = Omit<Knowledge, "content"> & { size: number; preview: string };
export type ConversationSummary = Conversation & { last_message: string | null };
export type ThreadMessage = Omit<Message, "sources"> & { sources: string[] };
export interface Overview {
  conversations: number;
  replies: number;
  answered: number;
  waiting: number;
  newLeads: number;
  daily: { date: string; count: number }[];
  unanswered: { id: number; question: string; conversation_id: string; created_at: string }[];
}

export type TelegramStatus =
  | { connected: false }
  | { connected: true; username: string; access: "approval" | "open"; error: string; users: TelegramUser[] };

export type CfoStatus =
  | { connected: false }
  | { connected: true; syncedAt: string; error: string; articles: number; apis: string[] };

export interface TestStatus {
  limit: number;
  live: boolean;
  search: IndexStatus;
  /** The latest first. */
  runs: TestRun[];
  questions: TestSummary[];
}

export class ApiError extends Error {}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body && !(body instanceof FormData) ? { "content-type": "application/json" } : undefined,
      body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("network");
  }
  if (response.ok) return response.json() as Promise<T>;
  const code = await response.json().then((e: { error: string }) => e.error, () => "default");
  if (code === "login_required") window.dispatchEvent(new Event("login-required"));
  throw new ApiError(code);
}

export const errorCode = (error: unknown) => (error instanceof ApiError ? error.message : "default");

/** Loads `path`; keeps the previous data on screen while it reloads. */
export function useApi<T>(path: string | null, refreshMs?: number) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: string }>({ path });
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!path) return;
    const request = ++latest.current;
    try {
      const data = await api<T>("GET", path);
      if (request === latest.current) setState({ path, data });
    } catch (error) {
      if (request === latest.current) {
        setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: errorCode(error) }));
      }
    }
  }, [path]);

  useEffect(() => {
    void reload();
    if (!refreshMs) return;
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, refreshMs);
    return () => clearInterval(timer);
  }, [reload, refreshMs]);

  return { data: state.data, error: state.error, stale: state.path !== path, reload };
}
