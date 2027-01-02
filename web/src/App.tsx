import {
  BookOpen, ChevronsLeft, ChevronsRight, ChevronsUpDown, ClipboardList, Diamond, House, KeyRound, LifeBuoy,
  ListChecks, LogOut, Megaphone, MessageCircle, Plus, Puzzle, Radio, Settings as SettingsIcon, Users, X,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { api, errorCode, useApi, type Assistant, type CurrentUser } from "./api.ts";
import { errorKey, LANGS, useI18n, type Lang } from "./i18n.tsx";
import { Channels } from "./pages/Channels.tsx";
import { Conversations } from "./pages/Conversations.tsx";
import { Home } from "./pages/Home.tsx";
import { Knowledge, KnowledgeEditor } from "./pages/Knowledge.tsx";
import { Leads } from "./pages/Leads.tsx";
import { Broadcasts, Help, Integrations } from "./pages/Other.tsx";
import { Settings } from "./pages/Settings.tsx";
import { ChangePassword, StaffPage } from "./pages/Staff.tsx";
import { Tests } from "./pages/Tests.tsx";
import { Dialog, Loading, useAction } from "./ui.tsx";

const NAV = [
  { to: "/", key: "home", icon: House, operator: true },
  { to: "/conversations", key: "conversations", icon: MessageCircle, operator: true },
  { to: "/requests", key: "leads", icon: ClipboardList, operator: true },
  { to: "/knowledge", key: "knowledge", icon: BookOpen },
  { to: "/tests", key: "tests", icon: ListChecks },
  { to: "/channels", key: "channels", icon: Radio },
  { to: "/broadcasts", key: "broadcasts", icon: Megaphone, soon: true },
  { to: "/integrations", key: "integrations", icon: Puzzle, soon: true },
] as const;

export interface PageProps {
  assistant: Assistant;
  user: CurrentUser;
  /** False for an operator, who has the conversations and the requests only. */
  canManage: boolean;
  reload: () => Promise<void>;
}

export function App() {
  const list = useApi<{ live: boolean; user: CurrentUser; assistants: Assistant[] }>("/admin/assistants");
  const [selected, setSelected] = useState(() => localStorage.getItem("assistant"));
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("sidebar") === "collapsed");
  const [peek, setPeek] = useState(false);
  const [loggedOut, setLoggedOut] = useState(false);
  const { t } = useI18n();
  const location = useLocation();

  useEffect(() => {
    const show = () => setLoggedOut(true);
    window.addEventListener("login-required", show);
    return () => window.removeEventListener("login-required", show);
  }, []);
  useEffect(() => setPeek(false), [location]);

  if (loggedOut) {
    return <Login onDone={async () => { await list.reload(); setLoggedOut(false); }} />;
  }
  if (!list.data) return <Loading error={list.error} retry={list.reload} />;

  const { assistants, live, user } = list.data;
  const choose = (id: string) => {
    localStorage.setItem("assistant", id);
    setSelected(id);
  };
  const assistant = assistants.find((a) => a.id === selected) ?? assistants[0];
  if (!assistant && user.role !== "owner") return <NoProjects />;
  if (!assistant) {
    return <CreateAssistant onCreated={async (id) => { choose(id); await list.reload(); }} />;
  }
  const collapse = (value: boolean) => {
    localStorage.setItem("sidebar", value ? "collapsed" : "open");
    setCollapsed(value);
    setPeek(false);
  };
  const canManage = user.role !== "operator";
  const props = { assistant, user, canManage, reload: list.reload };

  return (
    <div className={`app${collapsed ? " collapsed" : ""}${peek ? " peek" : ""}`}>
      <Sidebar
        assistant={assistant}
        assistants={assistants}
        user={user}
        onChoose={choose}
        onCreated={async (id) => { choose(id); await list.reload(); }}
        onCollapse={() => (peek ? setPeek(false) : collapse(true))}
        peek={peek}
      />
      {peek && <button className="backdrop" aria-label={t("close")} onClick={() => setPeek(false)} />}
      <div className="main">
        {!live && <Banner id="demo" text={t("demoMode")} />}
        {Boolean(assistant.is_sample) && <Banner id="sample" text={t("sampleData")} />}
        <main className="card-main" key={assistant.id}>
          <button
            className="icon-button expand"
            title={t("expand")}
            aria-label={t("expand")}
            onClick={() => (matchMedia("(max-width: 860px)").matches ? setPeek(true) : collapse(false))}
          >
            <ChevronsRight size={18} />
          </button>
          <Routes>
            <Route path="/" element={<Home {...props} />} />
            <Route path="/conversations/:id?" element={<Conversations {...props} />} />
            <Route path="/requests" element={<Leads {...props} />} />
            {canManage && <>
              <Route path="/knowledge" element={<Knowledge {...props} />} />
              <Route path="/knowledge/:id" element={<KnowledgeEditor key={location.key} {...props} />} />
              <Route path="/tests" element={<Tests {...props} />} />
              <Route path="/channels" element={<Channels {...props} />} />
              <Route path="/broadcasts" element={<Broadcasts />} />
              <Route path="/integrations" element={<Integrations />} />
              <Route path="/settings" element={<Settings {...props} />} />
            </>}
            {user.role === "owner" && <Route path="/staff" element={<StaffPage assistants={assistants} />} />}
            <Route path="/help" element={<Help />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

function Banner({ id, text }: { id: string; text: string }) {
  const { t } = useI18n();
  const [hidden, setHidden] = useState(() => sessionStorage.getItem(`banner-${id}`) === "hidden");
  if (hidden) return null;
  return (
    <div className="banner">
      <span>{text}</span>
      <button
        className="icon-button"
        title={t("close")}
        aria-label={t("close")}
        onClick={() => { sessionStorage.setItem(`banner-${id}`, "hidden"); setHidden(true); }}
      >
        <X size={17} />
      </button>
    </div>
  );
}

function Menu({ className, label, button, children }: {
  className: string; label: string; button: ReactNode; children: ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: Event) => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !menu.contains(event.target as Node)) {
        menu.open = false;
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details ref={ref} className="menu">
      <summary className={className} aria-label={label}>{button}<ChevronsUpDown size={15} className="muted" /></summary>
      <div className="menu-items" onClick={() => ref.current && (ref.current.open = false)}>{children}</div>
    </details>
  );
}

function Sidebar({ assistant, assistants, user, onChoose, onCreated, onCollapse, peek }: {
  assistant: Assistant; assistants: Assistant[]; user: CurrentUser; onChoose: (id: string) => void;
  onCreated: (id: string) => Promise<void>; onCollapse: () => void; peek: boolean;
}) {
  const { t, lang, setLang } = useI18n();
  const { run } = useAction();
  const [creating, setCreating] = useState(false);
  const [changing, setChanging] = useState(false);
  const owner = user.role === "owner";
  const Collapse = peek ? X : ChevronsLeft;
  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <Menu className="workspace" label={t("workspace")} button={<><span className="avatar">C</span><b>CFO Chatbot</b></>}>
          <div className="menu-title">{t("language")}</div>
          {(Object.keys(LANGS) as Lang[]).map((code) => (
            <button key={code} aria-pressed={code === lang} onClick={() => setLang(code)}>{LANGS[code]}</button>
          ))}
          <hr />
          {!owner && <>
            <div className="menu-title">{user.name}</div>
            <button onClick={() => setChanging(true)}><KeyRound size={16} /> {t("changePassword")}</button>
          </>}
          <button onClick={() => run(async () => { await api("POST", "/logout"); window.location.reload(); })}>
            <LogOut size={16} /> {t("logout")}
          </button>
        </Menu>
        <button className="icon-button" title={peek ? t("close") : t("collapse")} aria-label={peek ? t("close") : t("collapse")} onClick={onCollapse}>
          <Collapse size={18} />
        </button>
      </div>
      <Menu className="switcher" label={t("chooseAssistant")} button={<><Diamond size={13} fill={assistant.color} color={assistant.color} /><span>{assistant.name}</span></>}>
        {assistants.map((a) => (
          <button key={a.id} aria-pressed={a.id === assistant.id} onClick={() => onChoose(a.id)}>
            <Diamond size={13} fill={a.color} color={a.color} /> <span>{a.name}</span>
          </button>
        ))}
        {owner && <>
          <hr />
          <button onClick={() => setCreating(true)}><Plus size={16} /> {t("newAssistant")}</button>
        </>}
      </Menu>
      <nav>
        {NAV.filter((item) => user.role !== "operator" || "operator" in item).map(({ to, key, icon: Icon, ...rest }) => (
          <NavLink key={to} to={to} end={to === "/"}>
            <Icon size={19} /> {t(key)}
            {"soon" in rest && <span className="badge">{t("soon")}</span>}
          </NavLink>
        ))}
        {user.role !== "operator" && <>
          <hr />
          <NavLink to="/settings"><SettingsIcon size={19} /> {t("settings")}</NavLink>
        </>}
        <div className="spacer" />
        {owner && <NavLink to="/staff"><Users size={19} /> {t("staff")}</NavLink>}
        <NavLink to="/help"><LifeBuoy size={19} /> {t("help")}</NavLink>
      </nav>
      {changing && <ChangePassword onClose={() => setChanging(false)} />}
      {creating && (
        <Dialog small title={t("newAssistant")} onClose={() => setCreating(false)}>
          <AssistantForm onCreated={async (id) => { await onCreated(id); setCreating(false); }} />
        </Dialog>
      )}
    </aside>
  );
}

function AssistantForm({ onCreated }: { onCreated: (id: string) => Promise<void> }) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const created = await api<Assistant>("POST", "/admin/assistants", { name });
      navigate("/");
      await onCreated(created.id);
    });
  };
  return (
    <form className="form" onSubmit={submit}>
      <label>{t("assistantName")}
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
      </label>
      <button className="button primary" disabled={busy || !name.trim()}>{t("create")}</button>
    </form>
  );
}

function CreateAssistant(props: { onCreated: (id: string) => Promise<void> }) {
  const { t } = useI18n();
  return (
    <div className="login"><div className="panel">
      <h1>{t("newAssistant")}</h1>
      <AssistantForm {...props} />
    </div></div>
  );
}

/** Someone who has an account, but no project yet. */
function NoProjects() {
  const { t } = useI18n();
  const { run } = useAction();
  return (
    <div className="login"><div className="panel form">
      <h1>{t("noProjects")}</h1>
      <p className="muted">{t("noProjectsSub")}</p>
      <button className="button" onClick={() => run(async () => { await api("POST", "/logout"); window.location.reload(); })}>{t("logout")}</button>
    </div></div>
  );
}

function Login({ onDone }: { onDone: () => Promise<void> }) {
  const { t, lang, setLang } = useI18n();
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("POST", "/login", { login, password });
      await onDone();
    } catch (e) {
      setError(errorCode(e));
      setBusy(false);
    }
  };
  return (
    <div className="login">
      <form className="panel form" onSubmit={submit}>
        <h1>CFO Chatbot</h1>
        <label>{t("loginName")}
          <input autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={100} autoFocus value={login} onChange={(e) => setLogin(e.target.value)} />
        </label>
        <label>{t("password")}
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error ? <p className="error" role="alert">{t(errorKey(error))}</p> : <p className="hint">{t("loginHint")}</p>}
        <button className="button primary" disabled={busy || !password}>{t("login")}</button>
        <div className="langs">
          {(Object.keys(LANGS) as Lang[]).map((code) => (
            <button type="button" key={code} aria-pressed={code === lang} onClick={() => setLang(code)}>{LANGS[code]}</button>
          ))}
        </div>
      </form>
    </div>
  );
}
