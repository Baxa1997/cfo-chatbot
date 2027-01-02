import { AppWindow, ArrowRight, Camera, Globe, Phone, Send } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, useApi, type CfoStatus, type TelegramStatus } from "../api.ts";
import type { PageProps } from "../App.tsx";
import { errorKey, useFormat, useI18n } from "../i18n.tsx";
import { CodeBlock, Dialog, Loading, Page, useAction } from "../ui.tsx";

export function Channels(props: PageProps) {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const path = `/admin/assistants/${props.assistant.id}/telegram`;
  const telegram = useApi<TelegramStatus>(path, 5000);
  const status = telegram.data;
  const cfo = useApi<CfoStatus>(`/admin/assistants/${props.assistant.id}/cfo`, 5000);
  return (
    <Page title={t("channels")}>
      <p className="muted lead">{t("channelsSub")}</p>
      <div className="cards two">
        <div className="card">
          <div className="card-top">
            <span className="tile-icon"><Globe size={24} /></span>
            <div><h2>{t("site")}</h2><span className="pill good">{t("ready")}</span></div>
          </div>
          <p className="muted">{t("siteChannelSub")}</p>
          <button className="button primary" onClick={() => setParams({ install: "" })}>{t("connect")} <ArrowRight size={17} /></button>
        </div>
        <div className="card">
          <div className="card-top">
            <span className="tile-icon"><AppWindow size={24} /></span>
            <div><h2>{t("cfoApp")}</h2>
              {!cfo.data?.connected ? <span className="pill">{t("notConnected")}</span>
                : cfo.data.error ? <span className="pill warn">{t("hasProblem")}</span>
                : <span className="pill good">{t("connected")}</span>}
            </div>
          </div>
          <p className="muted">{t("cfoSub")}</p>
          <button className="button primary" onClick={() => setParams({ cfo: "" })}>
            {cfo.data?.connected ? t("manage") : t("connect")} <ArrowRight size={17} />
          </button>
        </div>
        <div className="card">
          <div className="card-top">
            <span className="tile-icon"><Send size={24} /></span>
            <div><h2>Telegram</h2>
              {!status?.connected ? <span className="pill">{t("notConnected")}</span>
                : status.error ? <span className="pill warn">{t("hasProblem")}</span>
                : <span className="pill good">{t("connected")}: @{status.username}</span>}
            </div>
          </div>
          <p className="muted">{t("telegramSub")}</p>
          <button className="button primary" onClick={() => setParams({ telegram: "" })}>
            {status?.connected ? t("manage") : t("connect")} <ArrowRight size={17} />
          </button>
        </div>
        {([["WhatsApp", Phone], ["Instagram", Camera]] as const).map(([name, Icon]) => (
          <div className="card" key={name}>
            <div className="card-top">
              <span className="tile-icon"><Icon size={24} /></span>
              <div><h2>{name}</h2><span className="pill">{t("soon")}</span></div>
            </div>
          </div>
        ))}
      </div>
      {params.has("telegram") && <TelegramDialog path={path} status={status} error={telegram.error} reload={telegram.reload} onClose={() => setParams({})} />}
      {params.has("cfo") && <CfoDialog {...props} status={cfo.data} error={cfo.error} refresh={cfo.reload} onClose={() => setParams({})} />}
      {params.has("install") && <Install {...props} onClose={() => setParams({})} />}
    </Page>
  );
}

function Install({ assistant, reload, onClose }: PageProps & { onClose: () => void }) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [origins, setOrigins] = useState(assistant.allowed_origins);
  return (
    <Dialog title={t("installChat")} onClose={onClose}>
      <p className="notice">{t("privacyNote")}</p>
      <h3>{t("step1")}</h3>
      <p className="muted">{t("installSub")}</p>
      <CodeBlock code={`<script src="${location.origin}/widget.js"\n  data-key="${assistant.public_key}" async></script>`} />
      <h3>{t("step2")}</h3>
      <p className="muted">{t("step2Sub")}</p>
      <CodeBlock code={`window.CfoChatbot?.setContext({\n  page: "Budget",\n  currency: "UZS",\n  rows: budgetRows,\n});`} />
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        void run(async () => { await api("PATCH", `/admin/assistants/${assistant.id}`, { allowed_origins: origins }); await reload(); }, t("saved"));
      }}>
        <label>{t("allowedSites")}
          <textarea rows={3} value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder="cfo.example.com" />
        </label>
        <p className="hint">{t("allowedSitesSub")}</p>
        <div className="row wrap">
          <button className="button primary" disabled={busy}>{t("save")}</button>
          {Boolean(assistant.is_sample) && <a className="button" href="/demo.html" target="_blank" rel="noreferrer">{t("openDemo")}</a>}
        </div>
      </form>
    </Dialog>
  );
}

function CfoDialog({ assistant, status, error, refresh, onClose }: PageProps & {
  status?: CfoStatus; error?: string; refresh: () => Promise<void>; onClose: () => void;
}) {
  const { t } = useI18n();
  const { time } = useFormat();
  const { busy, run } = useAction();
  const call = (method: string) =>
    run(async () => { await api(method, `/admin/assistants/${assistant.id}/cfo`); await refresh(); });

  if (!status) return <Dialog title={t("cfoApp")} onClose={onClose}><Loading error={error} retry={refresh} /></Dialog>;
  if (!status.connected) {
    return (
      <Dialog title={t("cfoApp")} text={t("cfoIntro")} onClose={onClose}>
        <button className="button primary" disabled={busy} onClick={() => call("POST")}>{t("connect")}</button>
      </Dialog>
    );
  }
  return (
    <Dialog title={t("cfoApp")} onClose={onClose}>
      <h3>{t("cfoStep1")}</h3>
      <p className="muted">{t("cfoStep1Sub")}</p>
      <CodeBlock code={`VITE_AI_GUIDE_ENABLED=true\nVITE_AI_GUIDE_CHAT_URL=${location.origin}/api/guide/chat?key=${assistant.public_key}`} />
      <h3>{t("cfoStep2")}</h3>
      <p className="muted">{t("cfoStep2Sub")}</p>
      <CodeBlock code={location.origin} />
      <h3>{t("cfoKnowledge")}</h3>
      {status.error && <p className="notice" role="alert">{t(errorKey(status.error))}</p>}
      <p>{t("cfoArticles")}: {status.articles}{status.syncedAt && ` · ${t("updated")}: ${time(status.syncedAt)}`}</p>
      <p className="muted">{t("cfoKnowledgeSub")}</p>
      <div className="row wrap">
        <button className="button" disabled={busy} onClick={() => call("POST")}>{t("updateNow")}</button>
        <button className="button danger" disabled={busy} onClick={() => call("DELETE")}>{t("cfoDisconnect")}</button>
      </div>
    </Dialog>
  );
}

function TelegramDialog({ path, status, error, reload, onClose }: {
  path: string; status?: TelegramStatus; error?: string; reload: () => Promise<void>; onClose: () => void;
}) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [token, setToken] = useState("");
  const change = (method: string, to: string, body?: unknown) =>
    run(async () => { await api(method, to, body); await reload(); });

  if (!status) return <Dialog title="Telegram" onClose={onClose}><Loading error={error} retry={reload} /></Dialog>;
  if (!status.connected) {
    return (
      <Dialog title="Telegram" text={t("telegramSteps")} onClose={onClose}>
        <form className="form" onSubmit={(e) => {
          e.preventDefault();
          void run(async () => { await api("POST", path, { token: token.trim() }); setToken(""); await reload(); });
        }}>
          <label>{t("botToken")}
            <input type="password" autoComplete="off" autoFocus value={token} onChange={(e) => setToken(e.target.value)} placeholder="123456789:AA…" />
          </label>
          <button className="button primary" disabled={busy || !token.trim()}>{t("connect")}</button>
        </form>
      </Dialog>
    );
  }
  const labels = { pending: t("personPending"), approved: t("personApproved"), blocked: t("personBlocked") };
  return (
    <Dialog title="Telegram" onClose={onClose}>
      <a className="text-link" href={`https://t.me/${status.username}`} target="_blank" rel="noreferrer">@{status.username}</a>
      {status.error && <p className="notice" role="alert">{t(errorKey(status.error))}</p>}
      <fieldset className="choices">
        <legend>{t("telegramAccess")}</legend>
        {([["approval", "accessApproval", "accessApprovalSub"], ["open", "accessOpen", "accessOpenSub"]] as const).map(([value, title, sub]) => (
          <label className="check" key={value}>
            <input type="radio" name="access" checked={status.access === value} disabled={busy} onChange={() => change("PATCH", path, { access: value })} />
            <span>{t(title)}<span className="hint">{t(sub)}</span></span>
          </label>
        ))}
      </fieldset>
      <h3>{t("people")}</h3>
      {!status.users.length && <p className="muted">{t("noPeople")}</p>}
      <ul className="people">
        {status.users.map((user) => {
          const update = (body: object) => change("PATCH", `/admin/telegram-users/${encodeURIComponent(user.id)}`, body);
          return (
            <li key={user.id}>
              <div className="row">
                <div className="grow">
                  <b className="ellipsis">{user.name || user.username || user.chat_id}</b>
                  {user.username && <span className="muted"> @{user.username}</span>}
                </div>
                <span className={`pill${user.status === "approved" ? " good" : user.status === "pending" ? " warn" : ""}`}>{labels[user.status]}</span>
              </div>
              <div className="row wrap">
                {user.status !== "approved" && <button className="button small primary" disabled={busy} onClick={() => update({ status: "approved" })}>{t("approve")}</button>}
                {user.status !== "blocked" && <button className="button small" disabled={busy} onClick={() => update({ status: "blocked" })}>{t("block")}</button>}
              </div>
              {user.status === "approved" && (
                <label className="check">
                  <input type="checkbox" checked={Boolean(user.notify)} disabled={busy} onChange={(e) => update({ notify: e.target.checked })} />
                  <span>{t("notifyPerson")}</span>
                </label>
              )}
            </li>
          );
        })}
      </ul>
      <div><button className="button danger" disabled={busy} onClick={() => change("DELETE", path)}>{t("disconnect")}</button></div>
    </Dialog>
  );
}
