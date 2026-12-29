import { Loader2, X, type LucideIcon } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { errorCode } from "./api.ts";
import { errorKey, useI18n } from "./i18n.tsx";

export function Page({ title, extra, actions, children }: {
  title: ReactNode; extra?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  return (
    <>
      <header className="page-header">
        <h1>{title}</h1>
        {extra}
        <div className="spacer" />
        {actions}
      </header>
      <div className="page-body">{children}</div>
    </>
  );
}

export function Empty({ icon: Icon, title, text, children }: {
  icon: LucideIcon; title: string; text?: string; children?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="empty-icon"><Icon size={24} /></span>
      <h2>{title}</h2>
      {text && <p>{text}</p>}
      {children}
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, items, label }: {
  value: T; onChange: (value: T) => void; label: string;
  items: { value: T; label: string; count?: number; icon?: LucideIcon }[];
}) {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {items.map(({ icon: Icon, ...item }) => (
        <button key={item.value} aria-pressed={item.value === value} onClick={() => onChange(item.value)}>
          {Icon && <Icon size={17} />}
          {item.label}
          {item.count !== undefined && <span className="count">{item.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Modal dialog: a sheet on the right, or a small centred box. */
export function Dialog({ title, text, onClose, small, children }: {
  title: string; text?: string; onClose: () => void; small?: boolean; children: ReactNode;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={small ? "modal" : "sheet"}
      aria-label={title}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current.close()}
    >
      <div className="dialog-inner">
        <button className="icon-button dialog-close" title={t("close")} aria-label={t("close")} onClick={() => ref.current?.close()}>
          <X size={18} />
        </button>
        <h2>{title}</h2>
        {text && <p className="muted">{text}</p>}
        {children}
      </div>
    </dialog>
  );
}

export function Loading({ error, retry }: { error?: string; retry?: () => void }) {
  const { t } = useI18n();
  if (error) {
    return (
      <div className="loading" role="alert">
        <p>{t(errorKey(error))}</p>
        {retry && <button className="button" onClick={retry}>{t("retry")}</button>}
      </div>
    );
  }
  return <div className="loading" role="status"><Loader2 className="spin" size={20} /> {t("loading")}</div>;
}

/** An empty text takes the current message away. */
type Notify = (text: string, kind?: "ok" | "error") => void;
const NotifyContext = createContext<Notify>(() => {});

export function NotifyProvider({ children }: { children: ReactNode }) {
  const [note, setNote] = useState<{ text: string; kind: "ok" | "error"; id: number } | null>(null);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(null), note.kind === "error" ? 7000 : 2500);
    return () => clearTimeout(timer);
  }, [note]);
  return (
    <NotifyContext value={(text, kind = "ok") => setNote(text ? { text, kind, id: Date.now() } : null)}>
      {children}
      <div className="toasts" role="status">{note && <Toast key={note.id} {...note} />}</div>
    </NotifyContext>
  );
}

/** A popover, because nothing else can appear above an open modal dialog. */
function Toast({ text, kind }: { text: string; kind: "ok" | "error" }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.showPopover();
  }, []);
  return <div ref={ref} popover="manual" className={`toast ${kind}`}>{text}</div>;
}

/** Runs a server action; reports failure to the user and returns whether it worked. */
export function useAction() {
  const notify = useContext(NotifyContext);
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<unknown>, success?: string): Promise<boolean> => {
    setBusy(true);
    notify("");
    try {
      await action();
      if (success) notify(success);
      return true;
    } catch (error) {
      notify(t(errorKey(errorCode(error))), "error");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

export function CodeBlock({ code }: { code: string }) {
  const { t } = useI18n();
  const { run } = useAction();
  return (
    <div className="code">
      <pre><code>{code}</code></pre>
      <button className="button small" onClick={() => run(() => navigator.clipboard.writeText(code), t("copied"))}>
        {t("copy")}
      </button>
    </div>
  );
}
