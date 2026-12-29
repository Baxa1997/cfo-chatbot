import { BookOpen, Calculator, Code, Handshake, Megaphone, Sheet, type LucideIcon } from "lucide-react";
import { useI18n, type StringKey } from "../i18n.tsx";
import { Empty, Page } from "../ui.tsx";

export function Broadcasts() {
  const { t } = useI18n();
  return <Page title={t("broadcasts")}><Empty icon={Megaphone} title={t("broadcastsTitle")} text={t("broadcastsSub")} /></Page>;
}

export function Integrations() {
  const { t } = useI18n();
  const items: [string, StringKey, LucideIcon][] = [
    ["1C", "oneCSub", Calculator],
    ["Google Sheets", "sheetsSub", Sheet],
    ["amoCRM", "crmSub", Handshake],
    ["Bitrix24", "crmSub", Handshake],
    ["Notion", "notionSub", BookOpen],
    [t("yourApi"), "apiSub", Code],
  ];
  return (
    <Page title={t("integrations")}>
      <p className="muted lead">{t("integrationsSub")}</p>
      <div className="cards three">
        {items.map(([name, sub, Icon]) => (
          <div className="card" key={name}>
            <div className="card-top between"><span className="tile-icon"><Icon size={24} /></span><span className="pill">{t("soon")}</span></div>
            <h2>{name}</h2>
            <p className="muted">{t(sub)}</p>
          </div>
        ))}
      </div>
    </Page>
  );
}

export function Help() {
  const { t } = useI18n();
  return (
    <Page title={t("help")}>
      <ol className="panel steps">
        {([["help1", "help1Sub"], ["help2", "help2Sub"], ["help3", "help3Sub"], ["help4", "help4Sub"]] as const).map(([title, text]) => (
          <li key={title}><b>{t(title)}</b><p className="muted">{t(text)}</p></li>
        ))}
      </ol>
    </Page>
  );
}
