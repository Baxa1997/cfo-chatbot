import { useState } from "react";
import { Link } from "react-router-dom";
import { api, useApi, type Overview } from "../api.ts";
import type { PageProps } from "../App.tsx";
import { useFormat, useI18n } from "../i18n.tsx";
import { Loading, Page, Tabs, useAction } from "../ui.tsx";

export function Home(props: PageProps) {
  return props.assistant.onboarded || !props.canManage ? <Dashboard {...props} /> : <Onboarding {...props} />;
}

function Onboarding({ assistant, reload }: PageProps) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [text, setText] = useState("");
  const finish = (about: string) =>
    run(async () => {
      if (about) {
        await api("POST", `/admin/assistants/${assistant.id}/knowledge`, {
          kind: "text", title: t("aboutProject"), content: about, priority: 3, status: "published",
        });
      }
      await api("PATCH", `/admin/assistants/${assistant.id}`, { onboarded: true, description: about });
      await reload();
    });
  return (
    <Page title={t("home")}>
      <div className="panel onboarding form">
        <div>
          <h2 id="onboard">{t("onboardTitle")}</h2>
          <p className="muted">{t("onboardSub")}</p>
        </div>
        <textarea aria-labelledby="onboard" rows={8} maxLength={20000} placeholder={t("onboardPlaceholder")} value={text} onChange={(e) => setText(e.target.value)} />
        <p className="hint">{t("onboardHint")}</p>
        <div className="row">
          <button className="button primary" disabled={busy || !text.trim()} onClick={() => finish(text.trim())}>{t("createAssistant")}</button>
          <button className="button ghost" disabled={busy} onClick={() => finish("")}>{t("skip")}</button>
        </div>
      </div>
    </Page>
  );
}

function Dashboard({ assistant, canManage }: PageProps) {
  const { t } = useI18n();
  const { number, day } = useFormat();
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const { data, error, stale, reload } = useApi<Overview>(
    `/admin/assistants/${assistant.id}/overview?days=${days}`, 30_000,
  );
  if (!data) return <Page title={t("home")}><Loading error={error} retry={reload} /></Page>;
  const share = data.replies ? `${Math.round((data.answered / data.replies) * 100)}%` : "–";
  return (
    <Page title={t("home")}>
      <div className="stack" style={{ opacity: stale ? 0.5 : 1 }}>
        <div>
          <Tabs label={t("period")} value={days} onChange={setDays}
            items={(["7", "30", "90"] as const).map((value) => ({ value, label: `${value} ${t("days")}` }))} />
        </div>
        <div className="tiles">
          <Tile to="/conversations" label={t("conversations")} value={number(data.conversations)} note={`${days} ${t("days")}`} />
          <Tile label={t("answeredShare")} value={share} note={`${number(data.replies)} ${t("ofReplies")}`} />
          <Tile to="/conversations" label={t("waiting")} value={number(data.waiting)} note={t("now")} />
          <Tile to="/requests" label={t("newLeads")} value={number(data.newLeads)} note={t("now")} />
        </div>
        <section className="panel">
          <h2>{t("perDay")}</h2>
          <DailyChart data={data.daily} />
          <details className="table-view">
            <summary>{t("asTable")}</summary>
            <table>
              <thead><tr><th>{t("date")}</th><th className="num">{t("conversations")}</th></tr></thead>
              <tbody>{data.daily.map((d) => <tr key={d.date}><td>{day(d.date)}</td><td className="num">{number(d.count)}</td></tr>)}</tbody>
            </table>
          </details>
        </section>
        <section className="panel">
          <h2>{t("unanswered")}</h2>
          <p className="muted">{data.unanswered.length ? t("unansweredSub") : t("noUnanswered")}</p>
          <ul className="list">
            {data.unanswered.map((q) => (
              <li key={q.id}>
                <Link to={`/conversations/${q.conversation_id}`} className="grow">{q.question}</Link>
                <span className="muted nowrap">{day(q.created_at)}</span>
                {canManage && <Link className="button small" to={`/knowledge/new?kind=qa&title=${encodeURIComponent(q.question)}`}>{t("addAnswer")}</Link>}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </Page>
  );
}

function Tile({ label, value, note, to }: { label: string; value: string; note: string; to?: string }) {
  const content = <><span className="tile-label">{label}</span><strong>{value}</strong><span className="muted">{note}</span></>;
  return to ? <Link className="tile" to={to}>{content}</Link> : <div className="tile">{content}</div>;
}

function DailyChart({ data }: { data: Overview["daily"] }) {
  const { t } = useI18n();
  const { number, day } = useFormat();
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.count));
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].find((s) => max / s <= 4) ?? Math.ceil(max / 4);
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  const every = Math.ceil(data.length / 6);
  return (
    <div className="chart" role="group" aria-label={t("perDay")}>
      <div className="plot">
        {ticks.map((tick) => (
          <div key={tick} className="grid-line" style={{ bottom: `${(tick / top) * 100}%` }}><span>{number(tick)}</span></div>
        ))}
        <div className="bars" onPointerLeave={() => setActive(null)}>
          {data.map((d, i) => (
            <div key={d.date} className={`bar${i === active ? " active" : ""}`} role="img" tabIndex={0}
              aria-label={`${day(d.date)}: ${number(d.count)}`}
              onPointerEnter={() => setActive(i)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}>
              {d.count > 0 && <i style={{ height: `${(d.count / top) * 100}%` }} />}
            </div>
          ))}
        </div>
        {active !== null && data[active] && (
          <div className="tooltip" style={{
            left: `${((active + 0.5) / data.length) * 100}%`,
            transform: `translateX(${active < data.length / 2 ? "10px" : "calc(-100% - 10px)"})`,
          }}>
            <strong>{number(data[active].count)}</strong><span>{day(data[active].date)}</span>
          </div>
        )}
      </div>
      <div className="axis" aria-hidden="true">
        {data.map((d, i) => <span key={d.date}>{i % every === 0 && <em>{day(d.date)}</em>}</span>)}
      </div>
    </div>
  );
}
