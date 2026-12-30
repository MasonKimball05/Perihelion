// The Tests panel: run the project's tests and see how each went. A failure
// opens at the line that failed; its message is under it.

import { useEffect, useMemo, useState } from "react";
import { useStore } from "../../store";
import { isRemote } from "../../remote";
import { plural } from "../../lsp/edits";
import { unsavedNames } from "../../unsaved";
import { Icon, ICONS } from "../../ui/Icon";
import { BROKEN, type Status, type TestResult } from "./parse";
import type { Suite } from "./runners";
import { debugTest, loadSuites, openTest, runAll, runTest, stopTests, useTests, type SuiteState } from "./state";

const MARK: Record<Status, { d: string; label: string }> = {
  passed: { d: ICONS.check, label: "Passed" },
  failed: { d: "M6 6l12 12M18 6L6 18", label: "Failed" },
  skipped: { d: ICONS.minus, label: "Skipped" },
  running: { d: ICONS.more, label: "Running" },
};
const seconds = (ms: number) => (ms < 9950 ? `${(ms / 1000).toFixed(1)} s` : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

export function TestsPanel() {
  const { suites, running, loading } = useTests();
  const root = useStore((s) => s.root);
  const unsaved = useStore((s) => unsavedNames(s.tabs).length);
  const [failedOnly, setFailedOnly] = useState(false);
  // New test files count the next time the panel opens.
  useEffect(() => void loadSuites(), []);

  if (!root) return <div className="panel-empty muted">Open a folder to run its tests.</div>;
  if (isRemote(root)) return <div className="panel-empty muted">Tests run in folders on this computer.</div>;
  if (!suites.length) {
    return <div className="panel-empty muted">{loading ? "Looking for tests…" : "No tests found. Perihelion knows Vitest, Jest, Cargo, Go, pytest, unittest and Django, and an npm test script."}</div>;
  }
  return (
    <div className="tests">
      <div className="tests-bar">
        {running ? (
          <button className="tests-run" onClick={stopTests}>
            <Icon d={ICONS.stop} size={12} /> Stop
          </button>
        ) : (
          <button className="tests-run" onClick={() => runAll()}>
            <Icon d={ICONS.play} size={12} /> {suites.length > 1 ? "Run all" : "Run tests"}
          </button>
        )}
        <label>
          <input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} /> Failed only
        </label>
        {unsaved > 0 && <span className="muted">{unsaved === 1 ? "1 file isn't saved" : `${unsaved} files aren't saved`}: tests run on what's on disk.</span>}
      </div>
      {suites.map((s) => (
        <SuiteView key={s.suite.id} state={s} running={running?.suite === s.suite.id ? running.since : null} busy={!!running} failedOnly={failedOnly} />
      ))}
    </div>
  );
}

function SuiteView({ state, running, busy, failedOnly }: { state: SuiteState; running: number | null; busy: boolean; failedOnly: boolean }) {
  const { suite, results, output, last } = state;
  const [showOutput, setShowOutput] = useState(false);
  const all = useMemo(() => [...results.values()], [results]);
  const count = (s: Status) => all.filter((r) => r.status === s).length;
  const failed = count("failed");
  const groups = useMemo(() => {
    const m = new Map<string, TestResult[]>();
    for (const r of all) if (!failedOnly || r.status === "failed") m.set(r.group, [...(m.get(r.group) ?? []), r]);
    const bad = (list: TestResult[]) => list.some((r) => r.status === "failed");
    return [...m].sort(([, a], [, b]) => Number(bad(b)) - Number(bad(a)));
  }, [all, failedOnly]);
  // It failed without a failing test to show: what it printed says why.
  const unexplained = !!last && !last.stopped && last.code !== 0 && !failed;

  const parts = [failed && `${failed} failed`, count("passed") && `${count("passed")} passed`, count("skipped") && `${count("skipped")} skipped`].filter(Boolean).join(", ");
  const summary = running
    ? `Running…${parts ? ` ${parts}` : ""}`
    : !last
      ? "Not run yet"
      : last.stopped
        ? `Stopped. ${parts}`
        : `${parts || (last.code === 0 ? (suite.kind === "other" ? "Passed" : "No tests ran") : "Couldn't run")} in ${seconds(last.ms)}`;

  return (
    <section>
      <div className="tests-suite">
        <b>{suite.label}</b>
        <span className={failed || unexplained ? "tests-bad" : "muted"} role="status">{summary}</span>
        {output.length > 0 && (
          <button className="link" onClick={() => setShowOutput(!showOutput)}>
            {showOutput ? "Hide output" : "Show output"}
          </button>
        )}
        {!busy && (
          <button className="icon-btn" title={`Run ${suite.label}`} onClick={() => runAll(suite)}>
            <Icon d={ICONS.play} size={12} />
          </button>
        )}
      </div>
      {(showOutput || unexplained) && <pre className="tests-output">{output.slice(-400).join("\n")}</pre>}
      {groups.map(([name, list]) => (
        <Group key={name} name={name} list={list} suite={suite} busy={busy} />
      ))}
    </section>
  );
}

function Group({ name, list, suite, busy }: { name: string; list: TestResult[]; suite: Suite; busy: boolean }) {
  const failed = list.filter((r) => r.status === "failed").length;
  const [open, setOpen] = useState<boolean | null>(null);
  // Failures are open until you close them; what passed stays out of the way.
  const shown = open ?? failed > 0;
  return (
    <div className="tests-group">
      <button className="tests-row tests-name" aria-expanded={shown} onClick={() => setOpen(!shown)}>
        <span className={`twisty ${shown ? "open" : ""}`}>
          <Icon d={ICONS.chevron} size={12} />
        </span>
        <Mark status={failed ? "failed" : list.some((r) => r.status === "running") ? "running" : list.every((r) => r.status === "skipped") ? "skipped" : "passed"} />
        {name} <span className="muted">{failed ? `${failed} of ${plural(list.length, "test")} failed` : plural(list.length, "test")}</span>
      </button>
      {shown &&
        list.map((r) => (
          <div key={r.id} className="tests-test">
            <div className="tests-row">
              <button className="tests-open" title={r.at ? "Go to where it failed" : "Go to the test"} onClick={() => void openTest(suite, r)}>
                <Mark status={r.status} />
                {r.name}
              </button>
              {suite.kind !== "other" && r.name !== BROKEN && (
                <button className="icon-btn" title="Debug this test" onClick={() => debugTest(suite, r)}>
                  <Icon d={ICONS.bug} size={13} />
                </button>
              )}
              {!busy && suite.kind !== "other" && (
                <button className="icon-btn" title="Run this test" onClick={() => runTest(suite, r)}>
                  <Icon d={ICONS.play} size={11} />
                </button>
              )}
            </div>
            {r.status === "failed" && r.message && <pre className="tests-message">{r.message}</pre>}
          </div>
        ))}
    </div>
  );
}

function Mark({ status }: { status: Status }) {
  return (
    <span className={`tests-mark ${status}`} role="img" aria-label={MARK[status].label}>
      <Icon d={MARK[status].d} size={13} />
    </span>
  );
}
