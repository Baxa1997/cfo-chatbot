import { ArrowLeft, CheckCheck, Headphones, Inbox, Mail, MessageCircle, Search, SendHorizontal } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { api, useApi, type ConversationSummary, type ThreadMessage } from "../api.ts";
import type { PageProps } from "../App.tsx";
import { useFormat, useI18n } from "../i18n.tsx";
import { Empty, Loading, Page, Tabs, useAction } from "../ui.tsx";

type Filter = "all" | "operator" | "unread";

/** Website visitors only have a number; people from Telegram have a name. */
const visitorName = ({ visitor }: ConversationSummary, label: string) =>
  visitor.startsWith("#") ? `${label} ${visitor}` : visitor;

export function Conversations({ assistant, canManage }: PageProps) {
  const { t } = useI18n();
  const { time } = useFormat();
  const { id } = useParams();
  const { run } = useAction();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const { data, error, reload } = useApi<ConversationSummary[]>(`/admin/assistants/${assistant.id}/conversations`, 5000);
  if (!data) return <Page title={t("conversations")}><Loading error={error} retry={reload} /></Page>;

  const matches: Record<Filter, (c: ConversationSummary) => boolean> = {
    all: () => true,
    operator: (c) => c.mode === "operator" || Boolean(c.needs_operator),
    unread: (c) => Boolean(c.unread),
  };
  const count = (f: Filter) => data.filter(matches[f]).length;
  const wanted = query.trim().toLowerCase();
  const visible = data.filter(
    (c) => matches[filter](c) && `${c.visitor} ${c.last_message ?? ""}`.toLowerCase().includes(wanted),
  );
  const current = data.find((c) => c.id === id);

  return (
    <Page title={t("conversations")}>
      <div className={`inbox${current ? " has-thread" : ""}`}>
        <div className="inbox-list">
          <div className="inbox-tools">
            <label className="search"><Search size={17} />
              <input type="search" placeholder={t("search")} aria-label={t("search")} value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            <button className="icon-button" title={t("readAll")} aria-label={t("readAll")}
              onClick={() => run(async () => { await api("POST", `/admin/assistants/${assistant.id}/conversations/read`); await reload(); })}>
              <CheckCheck size={19} />
            </button>
          </div>
          <div className="inbox-tabs">
            <Tabs label={t("conversations")} value={filter} onChange={setFilter} items={[
              { value: "all", label: t("all"), count: count("all"), icon: Inbox },
              { value: "operator", label: t("withOperator"), count: count("operator"), icon: Headphones },
              { value: "unread", label: t("unread"), count: count("unread"), icon: Mail },
            ]} />
          </div>
          {data.length === 0 ? (
            <Empty icon={Inbox} title={t("noConversations")} text={t("noConversationsSub")}>
              {canManage && <Link className="button" to="/channels">{t("installChat")}</Link>}
            </Empty>
          ) : (
            <ul className="threads">
              {visible.map((c) => (
                <li key={c.id}>
                  <Link to={`/conversations/${c.id}`} className={c.id === id ? "active" : ""}>
                    <span className="thread-top">
                      <b className="ellipsis">{visitorName(c, t("visitor"))}</b>
                      {Boolean(c.unread) && <span className="unread-dot" role="img" aria-label={t("unread")} />}
                      <span className="muted">{time(c.updated_at)}</span>
                    </span>
                    <span className="preview">{c.last_message}</span>
                    {c.needs_operator ? <span className="pill warn"><Headphones size={13} /> {t("waiting")}</span>
                      : c.mode === "operator" && <span className="pill"><Headphones size={13} /> {t("withOperator")}</span>}
                  </Link>
                </li>
              ))}
              {!visible.length && <li className="muted none">{t("nothingFound")}</li>}
            </ul>
          )}
        </div>
        {current ? <Thread key={current.id} conversation={current} onChange={reload} />
          : <div className="inbox-thread idle">{data.length > 0 && <Empty icon={MessageCircle} title={t("pickConversation")} />}</div>}
      </div>
    </Page>
  );
}

function Thread({ conversation, onChange }: { conversation: ConversationSummary; onChange: () => Promise<void> }) {
  const { t } = useI18n();
  const { time } = useFormat();
  const { busy, run } = useAction();
  const { data, error, reload } = useApi<ThreadMessage[]>(`/admin/conversations/${conversation.id}/messages`, 4000);
  const [text, setText] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const length = data?.length;
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [length]);

  const refresh = () => Promise.all([reload(), onChange()]);
  const setMode = (mode: "ai" | "operator") =>
    run(async () => { await api("PATCH", `/admin/conversations/${conversation.id}`, { mode }); await refresh(); });
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!text.trim() || busy) return;
    const sent = await run(async () => {
      await api("POST", `/admin/conversations/${conversation.id}/reply`, { text });
      await refresh();
    });
    if (sent) setText("");
  };
  const byOperator = conversation.mode === "operator";
  return (
    <div className="inbox-thread">
      <div className="thread-header">
        <Link to="/conversations" className="icon-button thread-back" aria-label={t("back")}><ArrowLeft size={18} /></Link>
        <div className="grow">
          <b>{visitorName(conversation, t("visitor"))}</b>
          <div className="muted ellipsis">{conversation.lang.toUpperCase()}{conversation.page_url && ` · ${conversation.page_url}`}</div>
        </div>
        <button className="button" disabled={busy} onClick={() => setMode(byOperator ? "ai" : "operator")}>
          {byOperator ? t("returnToAi") : t("takeOver")}
        </button>
      </div>
      <div className="messages" ref={log}>
        {!data ? <Loading error={error} retry={reload} /> : data.map((m) => (
          <div key={m.id} className={`message ${m.role}`}>
            <div className="bubble">{m.content}</div>
            <div className="meta">
              {m.role !== "user" && <b>{m.role === "operator" ? t("operator") : "AI"}</b>} {time(m.created_at)}
              {m.sources.length > 0 && <span>{t("sources")}: {m.sources.join(", ")}</span>}
              {m.answered === 0 && <span className="pill warn">{t("noAnswerFound")}</span>}
            </div>
          </div>
        ))}
      </div>
      <form className="reply" onSubmit={send}>
        <div className="row">
          <textarea rows={2} maxLength={4000} aria-label={t("replyPlaceholder")} placeholder={t("replyPlaceholder")} value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
            }} />
          <button className="button primary square" title={t("send")} aria-label={t("send")} disabled={busy || !text.trim()}><SendHorizontal size={18} /></button>
        </div>
        {!byOperator && <p className="hint">{t("replyNote")}</p>}
      </form>
    </div>
  );
}
