import { ListChecks, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, useApi, type TestStatus, type TestSummary } from "../api.ts";
import type { PageProps } from "../App.tsx";
import { useFormat, useI18n, type StringKey } from "../i18n.tsx";
import { Dialog, Empty, Loading, Page, Tabs, useAction } from "../ui.tsx";

type Filter = "all" | "wrong" | "passed";
type Draft = Pick<TestSummary, "question" | "expected"> & { known: boolean };

/** Keyed by what the server calls them (backend/cfo_chatbot/evals.py). */
const REASONS: Record<string, StringKey> = {
  answered_unknown: "testAnsweredUnknown",
  no_answer: "testNoAnswer",
  found_only: "testFoundOnly",
  no_claude: "testNoClaude",
  unavailable: "testUnavailable",
};
const PILLS = {
  passed: { label: "testPassed", style: "good" },
  failed: { label: "testFailed", style: "bad" },
  unchecked: { label: "testUnchecked", style: "warn" },
} as const;

/** One question a line. The right answer, if there is one, comes after "|" or a tab, as Excel copies two columns. */
export function readLines(text: string, known: boolean): Draft[] {
  return text
    .split("\n")
    .map((line) => {
      const at = line.search(/[|\t]/);
      const [question, expected] = at < 0 ? [line, ""] : [line.slice(0, at), line.slice(at + 1)];
      return { question: question.trim(), expected: expected.trim(), known };
    })
    .filter(({ question }) => question);
}

export function Tests({ assistant }: PageProps) {
  const { t, lang } = useI18n();
  const { number, time } = useFormat();
  const { busy, run } = useAction();
  const [filter, setFilter] = useState<Filter>("all");
  const [dialog, setDialog] = useState<"add" | TestSummary | null>(null);
  const path = `/admin/assistants/${assistant.id}/tests`;
  const { data, error, reload } = useApi<TestStatus>(path, 3000);
  if (!data) return <Page title={t("tests")}><Loading error={error} retry={reload} /></Page>;

  const { questions, runs } = data;
  const running = runs.find((r) => !r.finished_at);
  const [last, ...earlier] = runs.filter((r) => r.finished_at);
  const worse = questions.filter((q) => q.worse).length;
  const matches: Record<Filter, (q: TestSummary) => boolean> = {
    all: () => true,
    wrong: (q) => q.result !== undefined && q.result.status !== "passed",
    passed: (q) => q.result?.status === "passed",
  };
  const visible = questions.filter(matches[filter]);
  const start = () => run(async () => { await api("POST", `${path}/run`, { lang }); await reload(); });
  const remove = (id: string) => {
    if (!confirm(t("confirmDelete"))) return;
    void run(async () => { await api("DELETE", `/admin/tests/${id}`); await reload(); });
  };

  return (
    <Page title={t("tests")} actions={<>
      <button className="button" disabled={questions.length >= data.limit} onClick={() => setDialog("add")}><Plus size={17} /> {t("addQuestions")}</button>
      <button className="button primary" disabled={busy || Boolean(running) || !questions.length} onClick={start}><Play size={16} /> {t("runTests")}</button>
    </>}>
      {!questions.length ? (
        <Empty icon={ListChecks} title={t("noTests")} text={t("noTestsSub")}>
          <button className="button primary" onClick={() => setDialog("add")}>{t("addQuestions")}</button>
        </Empty>
      ) : (
        <div className="stack">
          {!data.live && <p className="notice">{t("testsDemo")}</p>}
          {running && data.search.state === "preparing" && (
            <p className="notice">{t("testsWaiting")} {data.search.done} / {data.search.total}</p>
          )}
          {(running || last) && (
            <section className="panel score" aria-live="polite">
              {running ? (
                <div className="grow">
                  <b>{t("testsRunning")} {number(running.done)} / {number(running.total)}</b>
                  <progress max={running.total} value={running.done} aria-label={t("testsRunning")} />
                </div>
              ) : last && (
                <div className="grow">
                  <strong>{number(last.passed)} / {number(last.total)}</strong>
                  <span className="muted">{t("testsRight")} · {time(last.finished_at)}</span>
                  {worse > 0 && <span className="pill bad">{t("testsWorse")}: {number(worse)}</span>}
                </div>
              )}
              {earlier.length > 0 && (
                <div className="earlier">
                  <span className="muted">{t("testsEarlier")}</span>
                  <ul>{earlier.slice(0, 4).map((r) => <li key={r.id}><b>{number(r.passed)} / {number(r.total)}</b> <span className="muted">{time(r.finished_at)}</span></li>)}</ul>
                </div>
              )}
            </section>
          )}
          <div className="scroll-x">
            <Tabs label={t("tests")} value={filter} onChange={setFilter} items={[
              { value: "all", label: t("all"), count: questions.length },
              { value: "wrong", label: t("testsWrong"), count: questions.filter(matches.wrong).length },
              { value: "passed", label: t("testsPassed"), count: questions.filter(matches.passed).length },
            ]} />
          </div>
          {!visible.length ? <p className="muted none">{t("nothingFound")}</p> : (
            <ul className="panel flush checks">
              {visible.map((q) => <li key={q.id}><Check question={q} onEdit={() => setDialog(q)} onDelete={() => remove(q.id)} /></li>)}
            </ul>
          )}
        </div>
      )}
      {dialog === "add" && <AddQuestions path={path} room={data.limit - questions.length} onAdded={reload} onClose={() => setDialog(null)} />}
      {dialog && dialog !== "add" && <EditQuestion question={dialog} onSaved={reload} onClose={() => setDialog(null)} />}
    </Page>
  );
}

function Check({ question, onEdit, onDelete }: { question: TestSummary; onEdit: () => void; onDelete: () => void }) {
  const { t } = useI18n();
  const { result } = question;
  // Without a right answer to compare with, nobody knows whether it is right.
  const pill = result && (result.code === "found_only" ? { label: "testFound", style: "" } as const : PILLS[result.status]);
  const reason = result && (result.code ? t(REASONS[result.code] ?? "testUnavailable") : result.note);
  return (
    <details>
      <summary>
        <span className="grow">{question.question}</span>
        {question.worse && <span className="pill bad">{t("testWorse")}</span>}
        <span className={`pill ${pill?.style ?? ""}`}>{t(pill?.label ?? "testNew")}</span>
      </summary>
      <div className="check-body">
        <dl>
          {question.known
            ? question.expected && <><dt>{t("rightAnswer")}</dt><dd>{question.expected}</dd></>
            : <><dt>{t("rightAnswer")}</dt><dd>{t("mustNotKnow")}</dd></>}
          {result && <><dt>{t("givenAnswer")}</dt><dd>{result.answer}</dd></>}
          {reason && <><dt>{t("testReason")}</dt><dd>{reason}</dd></>}
          {Boolean(result?.sources.length) && <><dt>{t("sources")}</dt><dd>{result!.sources.join(", ")}</dd></>}
        </dl>
        <div className="row wrap">
          {result?.code === "no_answer" && (
            <Link className="button small" to={`/knowledge/new?kind=qa&title=${encodeURIComponent(question.question)}`}>{t("addAnswer")}</Link>
          )}
          <button className="button small" onClick={onEdit}><Pencil size={14} /> {t("edit")}</button>
          <button className="button small danger" onClick={onDelete}><Trash2 size={14} /> {t("delete")}</button>
        </div>
      </div>
    </details>
  );
}

function Fields({ value, onChange }: { value: Draft; onChange: (value: Draft) => void }) {
  const { t } = useI18n();
  return (
    <>
      <label>{t("question")}
        <textarea rows={2} maxLength={1000} required autoFocus value={value.question} onChange={(e) => onChange({ ...value, question: e.target.value })} />
      </label>
      {value.known && (
        <label>{t("rightAnswer")}<span className="hint">{t("rightAnswerSub")}</span>
          <textarea rows={3} maxLength={2000} value={value.expected} onChange={(e) => onChange({ ...value, expected: e.target.value })} />
        </label>
      )}
      <Unknown known={value.known} onChange={(known) => onChange({ ...value, known })} />
    </>
  );
}

function Unknown({ known, onChange }: { known: boolean; onChange: (known: boolean) => void }) {
  const { t } = useI18n();
  return (
    <label className="check">
      <input type="checkbox" checked={!known} onChange={(e) => onChange(!e.target.checked)} />
      <span>{t("mustNotKnow")}<span className="hint">{t("mustNotKnowSub")}</span></span>
    </label>
  );
}

const BLANK: Draft = { question: "", expected: "", known: true };

function AddQuestions({ path, room, onAdded, onClose }: {
  path: string; room: number; onAdded: () => Promise<void>; onClose: () => void;
}) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [mode, setMode] = useState<"one" | "many">("one");
  const [one, setOne] = useState(BLANK);
  const [lines, setLines] = useState("");
  const [known, setKnown] = useState(true);
  const questions = mode === "one" ? [{ ...one, question: one.question.trim() }].filter((q) => q.question) : readLines(lines, known);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const added = await run(async () => { await api("POST", path, { questions }); await onAdded(); }, t("saved"));
    if (!added) return;
    if (mode === "many") onClose();
    // Ready for the next one.
    else setOne(BLANK);
  };
  return (
    <Dialog title={t("addQuestions")} text={t("noTestsSub")} onClose={onClose}>
      <div><Tabs label={t("addQuestions")} value={mode} onChange={setMode} items={[
        { value: "one", label: t("oneByOne") }, { value: "many", label: t("manyAtOnce") },
      ]} /></div>
      <form className="form" onSubmit={submit}>
        {mode === "one" ? <Fields value={one} onChange={setOne} /> : <>
          <label>{t("questionList")}<span className="hint">{t("questionListSub")}</span>
            <textarea rows={12} autoFocus placeholder={t("questionListExample")} value={lines} onChange={(e) => setLines(e.target.value)} />
          </label>
          <Unknown known={known} onChange={setKnown} />
        </>}
        {questions.length > room && <p className="error" role="alert">{t("err_too_many_questions")}</p>}
        <button className="button primary" disabled={busy || !questions.length || questions.length > room}>
          {t("add")}{mode === "many" && questions.length > 0 && `: ${questions.length}`}
        </button>
      </form>
    </Dialog>
  );
}

function EditQuestion({ question, onSaved, onClose }: { question: TestSummary; onSaved: () => Promise<void>; onClose: () => void }) {
  const { t } = useI18n();
  const { busy, run } = useAction();
  const [value, setValue] = useState<Draft>({ question: question.question, expected: question.expected, known: Boolean(question.known) });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const saved = await run(async () => { await api("PATCH", `/admin/tests/${question.id}`, value); await onSaved(); }, t("saved"));
    if (saved) onClose();
  };
  return (
    <Dialog title={t("edit")} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <Fields value={value} onChange={setValue} />
        <button className="button primary" disabled={busy || !value.question.trim()}>{t("save")}</button>
      </form>
    </Dialog>
  );
}
