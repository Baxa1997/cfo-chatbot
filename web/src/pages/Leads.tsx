import { ClipboardList, FileDown } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, useApi, type Lead } from "../api.ts";
import type { PageProps } from "../App.tsx";
import { useFormat, useI18n } from "../i18n.tsx";
import { Empty, Loading, Page, Tabs, useAction } from "../ui.tsx";

export function Leads({ assistant, canManage }: PageProps) {
  const { t } = useI18n();
  const { time } = useFormat();
  const { run } = useAction();
  const [filter, setFilter] = useState<Lead["status"] | "all">("all");
  const path = `/admin/assistants/${assistant.id}/leads`;
  const { data, error, reload } = useApi<Lead[]>(path, 15_000);
  if (!data) return <Page title={t("leads")}><Loading error={error} retry={reload} /></Page>;

  const statuses = [["new", t("statusNew")], ["reviewed", t("statusReviewed")], ["incomplete", t("statusIncomplete")]] as const;
  const visible = data.filter((l) => filter === "all" || l.status === filter);
  if (!data.length && !assistant.leads_enabled) {
    return (
      <Page title={t("leads")}>
        <Empty icon={ClipboardList} title={t("leadsOff")} text={t("leadsOffSub")}>
          {canManage && <Link className="button primary" to="/settings">{t("openSettings")}</Link>}
        </Empty>
      </Page>
    );
  }
  return (
    <Page title={t("leads")}>
      <div className="stack">
        <div className="row wrap between">
          <Tabs label={t("status")} value={filter} onChange={setFilter} items={[
            { value: "all", label: t("all"), count: data.length },
            ...statuses.map(([value, label]) => ({ value, label, count: data.filter((l) => l.status === value).length })),
          ]} />
          {data.length > 0 && <a className="button" href={`/api${path}.csv`} download><FileDown size={17} /> {t("downloadCsv")}</a>}
        </div>
        {!visible.length ? <Empty icon={ClipboardList} title={t("noLeads")} text={t("noLeadsSub")} /> : (
          <div className="panel flush scroll-x">
            <table>
              <thead><tr><th>{t("date")}</th><th>{t("name")}</th><th>{t("contact")}</th><th>{t("request")}</th><th>{t("status")}</th></tr></thead>
              <tbody>
                {visible.map((lead) => (
                  <tr key={lead.id}>
                    <td className="nowrap muted">{time(lead.created_at)}</td>
                    <td>{lead.name || "–"}</td>
                    <td>{lead.contact || "–"}</td>
                    <td className="wide">{lead.request || "–"}
                      {lead.conversation_id && <><br /><Link className="text-link" to={`/conversations/${lead.conversation_id}`}>{t("openConversation")}</Link></>}
                    </td>
                    <td>
                      <select aria-label={t("status")} value={lead.status}
                        onChange={(e) => run(async () => { await api("PATCH", `/admin/leads/${lead.id}`, { status: e.target.value }); await reload(); })}>
                        {statuses.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Page>
  );
}
