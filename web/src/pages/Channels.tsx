import { ArrowRight, Camera, Globe, Phone, Send } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api.ts";
import type { PageProps } from "../App.tsx";
import { useI18n } from "../i18n.tsx";
import { CodeBlock, Dialog, Page, useAction } from "../ui.tsx";

export function Channels(props: PageProps) {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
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
        {([["Telegram", Send], ["WhatsApp", Phone], ["Instagram", Camera]] as const).map(([name, Icon]) => (
          <div className="card" key={name}>
            <div className="card-top">
              <span className="tile-icon"><Icon size={24} /></span>
              <div><h2>{name}</h2><span className="pill">{t("soon")}</span></div>
            </div>
          </div>
        ))}
      </div>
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
