import { Plus, Users } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, useApi, type Assistant, type StaffMember } from "../api.ts";
import { useI18n } from "../i18n.tsx";
import { CodeBlock, Dialog, Empty, Loading, Page, useAction } from "../ui.tsx";

const ROLES = [
  { value: "operator", label: "roleOperator", sub: "roleOperatorSub" },
  { value: "manager", label: "roleManager", sub: "roleManagerSub" },
] as const;
const MIN_PASSWORD = 10;

/** 16 characters that can't be mistaken for one another when read aloud or copied by hand. */
function newPassword(): string {
  const letters = "abcdefghjkmnpqrstuvwxyz23456789"; // 31 of them: the remainder below favours none by much.
  return Array.from(crypto.getRandomValues(new Uint32Array(16)), (n) => letters[n % letters.length])
    .join("")
    .replace(/(.{4})(?=.)/g, "$1-");
}

export function StaffPage({ assistants }: { assistants: Assistant[] }) {
  const { t } = useI18n();
  const [dialog, setDialog] = useState<"new" | StaffMember | null>(null);
  const { data, error, reload } = useApi<StaffMember[]>("/admin/staff");
  if (!data) return <Page title={t("staff")}><Loading error={error} retry={reload} /></Page>;
  const names = (ids: string[]) => assistants.filter((a) => ids.includes(a.id)).map((a) => a.name).join(", ");
  return (
    <Page title={t("staff")} actions={<button className="button primary" onClick={() => setDialog("new")}><Plus size={17} /> {t("addStaff")}</button>}>
      {!data.length ? (
        <Empty icon={Users} title={t("noStaff")} text={t("staffSub")}>
          <button className="button primary" onClick={() => setDialog("new")}>{t("addStaff")}</button>
        </Empty>
      ) : (
        <div className="stack">
          <p className="muted">{t("staffSub")}</p>
          <ul className="panel flush entries">
            {data.map((person) => (
              <li key={person.id}><button onClick={() => setDialog(person)}>
                <span className="grow"><b>{person.name}</b><span className="preview">{person.login} · {names(person.projects) || t("noProjects")}</span></span>
                <span className="pill">{t(person.role === "manager" ? "roleManager" : "roleOperator")}</span>
              </button></li>
            ))}
          </ul>
        </div>
      )}
      {dialog && (
        <StaffForm person={dialog === "new" ? undefined : dialog} assistants={assistants} reload={reload} onClose={() => setDialog(null)} />
      )}
    </Page>
  );
}

function StaffForm({ person, assistants, reload, onClose }: {
  person?: StaffMember; assistants: Assistant[]; reload: () => Promise<void>; onClose: () => void;
}) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [form, setForm] = useState(() => ({
    name: person?.name ?? "",
    login: person?.login ?? "",
    password: person ? "" : newPassword(),
    role: person?.role ?? ("operator" as StaffMember["role"]),
    projects: person?.projects ?? (assistants.length === 1 ? [assistants[0].id] : []),
  }));
  const [given, setGiven] = useState("");
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((f) => ({ ...f, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { password, ...rest } = form;
    const saved = await run(async () => {
      if (person) await api("PATCH", `/admin/staff/${person.id}`, { ...rest, ...(password && { password }) });
      else await api("POST", "/admin/staff", form);
      await reload();
    }, t("saved"));
    if (!saved) return;
    // Nobody can look the password up later, so this is the moment to pass it on.
    if (password) setGiven([location.origin, `${t("loginName")}: ${form.login}`, `${t("password")}: ${password}`].join("\n"));
    else onClose();
  };
  const remove = () => {
    if (!confirm(`${person!.name}: ${t("confirmDelete")}`)) return;
    void run(async () => { await api("DELETE", `/admin/staff/${person!.id}`); await reload(); onClose(); });
  };

  if (given) {
    return (
      <Dialog title={form.name} text={t("giveAccess")} onClose={onClose}>
        <CodeBlock code={given} />
        <button className="button primary" onClick={onClose}>{t("close")}</button>
      </Dialog>
    );
  }
  return (
    <Dialog title={person ? person.name : t("addStaff")} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>{t("staffName")}<input required maxLength={80} autoFocus value={form.name} onChange={(e) => set("name", e.target.value)} /></label>
        <label>{t("loginName")}<span className="hint">{t("loginNameSub")}</span>
          <input required minLength={3} maxLength={100} pattern="[A-Za-z0-9._@+\-]{3,}" autoCapitalize="none" autoComplete="off" spellCheck={false}
            value={form.login} onChange={(e) => set("login", e.target.value.trim())} /></label>
        <label>{t(person ? "newPassword" : "password")}<span className="hint">{t(person ? "newPasswordSub" : "passwordSub")}</span>
          <input required={!person} minLength={MIN_PASSWORD} maxLength={200} autoComplete="off" spellCheck={false} value={form.password} onChange={(e) => set("password", e.target.value)} /></label>
        <fieldset className="choices"><legend>{t("role")}</legend>
          {ROLES.map(({ value, label, sub }) => (
            <label className="check" key={value}>
              <input type="radio" name="role" checked={form.role === value} onChange={() => set("role", value)} />
              <span>{t(label)}<span className="hint">{t(sub)}</span></span>
            </label>
          ))}
        </fieldset>
        <fieldset className="choices"><legend>{t("projects")}</legend>
          {assistants.map((a) => (
            <label className="check" key={a.id}>
              <input type="checkbox" checked={form.projects.includes(a.id)}
                onChange={(e) => set("projects", e.target.checked ? [...form.projects, a.id] : form.projects.filter((id) => id !== a.id))} />
              <span>{a.name}</span>
            </label>
          ))}
        </fieldset>
        <div className="row wrap between">
          <button className="button primary" disabled={busy || !form.projects.length}>{t(person ? "save" : "addStaff")}</button>
          {person && <button type="button" className="button danger" disabled={busy} onClick={remove}>{t("delete")}</button>}
        </div>
      </form>
    </Dialog>
  );
}

export function ChangePassword({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(() => api("POST", "/admin/me/password", { current, password }), t("saved"))) onClose();
  };
  return (
    <Dialog small title={t("changePassword")} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>{t("currentPassword")}<input type="password" required autoFocus autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></label>
        <label>{t("newPassword")}<span className="hint">{t("passwordSub")}</span>
          <input type="password" required minLength={MIN_PASSWORD} maxLength={200} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <button className="button primary" disabled={busy}>{t("save")}</button>
      </form>
    </Dialog>
  );
}
