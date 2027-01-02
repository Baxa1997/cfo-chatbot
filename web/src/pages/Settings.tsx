import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api.ts";
import type { PageProps } from "../App.tsx";
import { LANGS, useI18n, type Lang } from "../i18n.tsx";
import { Page, useAction } from "../ui.tsx";

export function Settings({ assistant, user, reload }: PageProps) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    name: assistant.name,
    description: assistant.description,
    instructions: assistant.instructions,
    welcome: assistant.welcome,
    color: assistant.color,
    default_lang: assistant.default_lang,
    leads_enabled: Boolean(assistant.leads_enabled),
  });
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));
  const save = () => run(async () => { await api("PATCH", `/admin/assistants/${assistant.id}`, form); await reload(); }, t("saved"));
  const remove = () => {
    if (!confirm(`${assistant.name}: ${t("confirmDelete")}`)) return;
    void run(async () => { await api("DELETE", `/admin/assistants/${assistant.id}`); navigate("/"); await reload(); });
  };
  return (
    <Page title={t("settings")} actions={<button className="button primary" disabled={busy || !form.name.trim()} onClick={save}>{t("save")}</button>}>
      <div className="stack narrow">
        <section className="panel form">
          <h2>{t("general")}</h2>
          <label>{t("assistantName")}<input maxLength={80} value={form.name} onChange={(e) => set("name", e.target.value)} /></label>
          <label>{t("description")}<span className="hint">{t("descriptionSub")}</span>
            <textarea rows={4} maxLength={20000} value={form.description} onChange={(e) => set("description", e.target.value)} /></label>
          <label>{t("instructions")}<span className="hint">{t("instructionsSub")}</span>
            <textarea rows={4} maxLength={20000} value={form.instructions} onChange={(e) => set("instructions", e.target.value)} /></label>
        </section>
        <section className="panel form">
          <h2>{t("look")}</h2>
          <label>{t("welcome")}<span className="hint">{t("welcomeSub")}</span>
            <textarea rows={2} maxLength={500} value={form.welcome} onChange={(e) => set("welcome", e.target.value)} /></label>
          <div className="row wrap">
            <label className="grow">{t("defaultLang")}
              <select value={form.default_lang} onChange={(e) => set("default_lang", e.target.value as Lang)}>
                {Object.entries(LANGS).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
            </label>
            <label>{t("color")}<input type="color" value={form.color} onChange={(e) => set("color", e.target.value)} /></label>
          </div>
          <label className="check">
            <input type="checkbox" checked={form.leads_enabled} onChange={(e) => set("leads_enabled", e.target.checked)} />
            <span>{t("collectLeads")}<span className="hint">{t("collectLeadsSub")}</span></span>
          </label>
        </section>
        {user.role === "owner" && (
          <section className="panel row wrap between">
            <div><h2>{t("deleteAssistant")}</h2><p className="muted">{t("deleteAssistantSub")}</p></div>
            <button className="button danger" disabled={busy} onClick={remove}>{t("delete")}</button>
          </section>
        )}
      </div>
    </Page>
  );
}
