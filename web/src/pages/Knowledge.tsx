import {
  ArrowLeft, BookOpen, ChevronRight, CircleHelp, File, FileText, Globe, Play, Plus, SendHorizontal, Trash2, Wrench,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, useApi, type IndexStatus, type Knowledge as Entry, type KnowledgeSummary } from "../api.ts";
import type { PageProps } from "../App.tsx";
import { useFormat, useI18n } from "../i18n.tsx";
import { Dialog, Empty, Loading, Page, Tabs, useAction } from "../ui.tsx";

const KINDS = [
  { value: "text", label: "texts", sub: "textSub", icon: FileText },
  { value: "file", label: "files", sub: "fileSub", icon: File },
  { value: "qa", label: "exactAnswers", sub: "qaSub", icon: CircleHelp },
  { value: "site", label: "sites", sub: "siteSub", icon: Globe },
] as const;

function size(bytes: number) {
  return bytes < 1000 ? `${bytes} B` : bytes < 1_000_000 ? `${(bytes / 1000).toFixed(1)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function Knowledge({ assistant }: PageProps) {
  const { t } = useI18n();
  const { day } = useFormat();
  const [filter, setFilter] = useState<Entry["kind"] | "all">("all");
  const [dialog, setDialog] = useState<"add" | "test" | null>(null);
  const { data, error, reload } = useApi<{ limit: number; search: IndexStatus; entries: KnowledgeSummary[] }>(
    `/admin/assistants/${assistant.id}/knowledge`, 5000,
  );
  if (!data) return <Page title={t("knowledge")}><Loading error={error} retry={reload} /></Page>;

  const used = data.entries.reduce((sum, e) => sum + e.size, 0);
  const visible = data.entries.filter((e) => filter === "all" || e.kind === filter);
  return (
    <Page title={t("knowledge")}
      extra={<span className="usage"><progress max={data.limit} value={used} aria-hidden="true" /> {size(used)} / {size(data.limit)}</span>}
      actions={<>
        <button className="button" onClick={() => setDialog("test")}><Play size={16} /> {t("test")}</button>
        <button className="button primary" onClick={() => setDialog("add")}><Plus size={17} /> {t("addKnowledge")}</button>
      </>}>
      <div className="stack">
        {data.search.total > 0 && data.search.state === "preparing" && (
          <p className="notice">{t("searchPreparing")} {data.search.done} / {data.search.total}</p>
        )}
        {data.search.total > 0 && data.search.state === "failed" && <p className="notice">{t("searchFailed")}</p>}
        <div className="scroll-x">
          <Tabs label={t("knowledge")} value={filter} onChange={setFilter} items={[
            { value: "all", label: t("all"), count: data.entries.length },
            ...KINDS.map((k) => ({ value: k.value, label: t(k.label), icon: k.icon, count: data.entries.filter((e) => e.kind === k.value).length })),
          ]} />
        </div>
        {!visible.length ? (
          <Empty icon={BookOpen} title={data.entries.length ? t("nothingFound") : t("noKnowledge")} text={t("noKnowledgeSub")}>
            <button className="button primary" onClick={() => setDialog("add")}>{t("addKnowledge")}</button>
          </Empty>
        ) : (
          <ul className="panel flush entries">
            {visible.map((entry) => {
              const Icon = KINDS.find((k) => k.value === entry.kind)!.icon;
              return (
                <li key={entry.id}><Link to={`/knowledge/${entry.id}`}>
                  <Icon size={19} className="muted" />
                  <span className="grow"><b>{entry.title || t("untitled")}</b><span className="preview">{entry.preview}</span></span>
                  {entry.status === "draft" && <span className="pill">{t("draft")}</span>}
                  <span className="muted nowrap entry-meta">{size(entry.size)} · {day(entry.updated_at)}</span>
                </Link></li>
              );
            })}
          </ul>
        )}
        <section className="live-data">
          <h2>{t("liveData")}</h2>
          <p className="muted">{t("liveDataSub")}</p>
          <Link className="button" to="/channels?install"><Wrench size={16} /> {t("installChat")}</Link>
        </section>
      </div>
      {dialog === "add" && <AddKnowledge assistantId={assistant.id} onClose={() => setDialog(null)} onAdded={async () => { await reload(); setDialog(null); }} />}
      {dialog === "test" && <TestPanel assistantId={assistant.id} onClose={() => setDialog(null)} />}
    </Page>
  );
}

function AddKnowledge({ assistantId, onClose, onAdded }: { assistantId: string; onClose: () => void; onAdded: () => Promise<void> }) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const navigate = useNavigate();
  const file = useRef<HTMLInputElement>(null);
  const [askUrl, setAskUrl] = useState(false);
  const [url, setUrl] = useState("");
  const pick = (kind: Entry["kind"]) => {
    if (kind === "file") file.current?.click();
    else if (kind === "site") setAskUrl(true);
    else navigate(`/knowledge/new?kind=${kind}`);
  };
  const upload = (files: FileList | null) => {
    if (!files?.length) return;
    void run(async () => {
      for (const item of files) {
        const form = new FormData();
        form.set("file", item);
        await api("POST", `/admin/assistants/${assistantId}/knowledge/file`, form);
      }
      await onAdded();
    }, t("saved"));
  };
  const addSite = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await api("POST", `/admin/assistants/${assistantId}/knowledge/site`, { url });
      await onAdded();
    }, t("saved"));
  };
  return (
    <Dialog title={t("addKnowledge")} text={t("noKnowledgeSub")} onClose={onClose}>
      <div className="options">
        {KINDS.map(({ value, label, sub, icon: Icon }) => (
          <button key={value} disabled={busy} onClick={() => pick(value)}>
            <span className="tile-icon"><Icon size={20} /></span>
            <span className="grow"><b>{t(label)}</b><span className="muted">{t(sub)}</span></span>
            <ChevronRight size={18} className="muted" />
          </button>
        ))}
      </div>
      <input ref={file} type="file" hidden multiple accept=".pdf,.docx,.xlsx,.csv,.txt,.md,.json"
        onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
      {askUrl && (
        <form className="form" onSubmit={addSite}>
          <label>{t("siteUrl")}<input type="url" required autoFocus placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
          <button className="button primary" disabled={busy || !url}>{t("addKnowledge")}</button>
        </form>
      )}
      {busy && <Loading />}
    </Dialog>
  );
}

export function TestPanel({ assistantId, onClose }: { assistantId: string; onClose: () => void }) {
  const { t, lang } = useI18n();
  const { busy, run } = useAction();
  const [text, setText] = useState("");
  const [messages, setMessages] = useState<{ role: "user" | "assistant"; content: string; sources?: string[]; answered?: boolean }[]>([]);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages, busy]);
  const ask = async (event: FormEvent) => {
    event.preventDefault();
    const question = text.trim();
    if (!question || busy) return;
    const before = messages;
    setMessages([...before, { role: "user", content: question }]);
    setText("");
    const worked = await run(async () => {
      const answer = await api<{ text: string; sources: string[]; answered: boolean }>("POST", `/admin/assistants/${assistantId}/test`, {
        text: question, lang, history: before.slice(-20).map(({ role, content }) => ({ role, content })),
      });
      setMessages((m) => [...m, { role: "assistant", content: answer.text, sources: answer.sources, answered: answer.answered }]);
    });
    if (!worked) {
      setMessages(before);
      setText(question);
    }
  };
  return (
    <Dialog title={t("testTitle")} text={t("testSub")} onClose={onClose}>
      <div className="messages test" role="log">
        {messages.map((m, i) => (
          <div key={i} className={`message ${m.role}`}>
            <div className="bubble">{m.content}</div>
            <div className="meta">
              {Boolean(m.sources?.length) && <span>{t("sources")}: {m.sources!.join(", ")}</span>}
              {m.answered === false && <span className="pill warn">{t("noAnswerFound")}</span>}
            </div>
          </div>
        ))}
        {busy && <div className="message"><div className="bubble muted">{t("thinking")}</div></div>}
        <div ref={end} />
      </div>
      <form className="row" onSubmit={ask}>
        <input autoFocus maxLength={4000} aria-label={t("askSomething")} placeholder={t("askSomething")} value={text} onChange={(e) => setText(e.target.value)} />
        <button className="button primary square" title={t("send")} aria-label={t("send")} disabled={busy || !text.trim()}><SendHorizontal size={18} /></button>
      </form>
    </Dialog>
  );
}

export function KnowledgeEditor({ assistant }: PageProps) {
  const { t } = useI18n();
  const { id } = useParams();
  const [params] = useSearchParams();
  const isNew = id === "new";
  const { data, error, reload } = useApi<Entry>(isNew ? null : `/admin/knowledge/${id}`);
  if (!isNew && !data) return <Page title={t("knowledge")}><Loading error={error} retry={reload} /></Page>;
  return (
    <EditorForm assistantId={assistant.id} entry={data ?? {
      id: undefined, kind: params.get("kind") === "qa" ? "qa" : "text", title: params.get("title") ?? "",
      content: "", priority: 1, status: "draft", source: "",
    }} />
  );
}

type Editable = Pick<Entry, "kind" | "title" | "content" | "priority" | "status" | "source"> & { id?: string };

function EditorForm({ entry, assistantId }: { entry: Editable; assistantId: string }) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const navigate = useNavigate();
  const [title, setTitle] = useState(entry.title);
  const [content, setContent] = useState(entry.content);
  const [priority, setPriority] = useState(entry.priority);
  const [testing, setTesting] = useState(false);
  const qa = entry.kind === "qa";
  const complete = Boolean(content.trim() && (!qa || title.trim()));
  const save = (status: Entry["status"]) =>
    run(async () => {
      const values = { title: title || t("untitled"), content, priority, status };
      if (entry.id) await api("PATCH", `/admin/knowledge/${entry.id}`, values);
      else await api("POST", `/admin/assistants/${assistantId}/knowledge`, { ...values, kind: entry.kind });
      navigate("/knowledge");
    }, t("saved"));
  const remove = () => {
    if (!confirm(t("confirmDelete"))) return;
    void run(async () => { await api("DELETE", `/admin/knowledge/${entry.id}`); navigate("/knowledge"); });
  };
  const published = entry.status === "published";
  return (
    <Page
      title={<span className="row"><Link className="icon-button" to="/knowledge" aria-label={t("back")}><ArrowLeft size={18} /></Link>{t("knowledge")}</span>}
      extra={<span className={`pill${published ? " good" : ""}`}>{published ? t("published") : t("draft")}</span>}
      actions={<>
        <button className="button hide-small" onClick={() => setTesting(true)}><Play size={16} /> {t("test")}</button>
        {entry.id && <button className="icon-button" title={t("delete")} aria-label={t("delete")} disabled={busy} onClick={remove}><Trash2 size={18} /></button>}
        <button className="button" disabled={busy || !complete} onClick={() => save("draft")}>{published ? t("unpublish") : t("saveDraft")}</button>
        <button className="button primary" disabled={busy || !complete} onClick={() => save("published")}>{published ? t("save") : t("publish")}</button>
      </>}>
      <div className="editor">
        <div className="editor-meta">
          <span className="muted" id="priority">{t("priority")}:</span>
          <span className="dots" role="radiogroup" aria-labelledby="priority">
            {[1, 2, 3, 4, 5].map((n) => (
              <label key={n} className={n <= priority ? "on" : ""}>
                <input type="radio" name="priority" aria-label={`${n}/5`} checked={n === priority} onChange={() => setPriority(n)} />
              </label>
            ))}
          </span>
          <span className="muted">{priority}/5</span>
          {entry.source && <span className="muted ellipsis">{entry.source}</span>}
        </div>
        <textarea className="title-input" rows={1} maxLength={300} aria-label={qa ? t("question") : t("untitled")} placeholder={qa ? t("question") : t("untitled")}
          value={title} onChange={(e) => setTitle(e.target.value.replaceAll("\n", " "))} />
        <textarea className="body-input" aria-label={qa ? t("answerText") : t("textBody")} placeholder={qa ? t("answerText") : t("textBody")} value={content} onChange={(e) => setContent(e.target.value)} />
      </div>
      {testing && <TestPanel assistantId={assistantId} onClose={() => setTesting(false)} />}
    </Page>
  );
}
