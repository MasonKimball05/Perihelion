// The Away sidebar: when the PC works on its own, what to do next, and what
// came back (Accept merges the branch on the PC, Discard deletes it).

import { useEffect, useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { toast, useStore } from "../../store";
import { openView } from "../../workspace";
import { isRemote, parseRemote, remoteProjects, type RemoteProject } from "../../remote";
import { act, actionsFor, addTask, ago, duration, modeNote, ROUND_LABEL, setMode, STATUS_LABEL, visibleTasks, waiting, type Action, type Mode, type Show, type Task } from "./api";
import { refreshAway, setAway, useAway, watchAway } from "./state";
import { isSubmitKey } from "../../keys";

const MODES: { mode: Mode; label: string }[] = [
  { mode: "off", label: "Off" },
  { mode: "idle", label: "When idle" },
  { mode: "on", label: "On" },
];

const SHOWS: { show: Show; label: string }[] = [
  { show: "you", label: "Needs you" },
  { show: "active", label: "In progress" },
  { show: "finished", label: "Finished" },
  { show: "all", label: "All" },
];

const EMPTY: Record<Show, string> = {
  you: "Nothing is waiting for you.",
  active: "Nothing queued or working.",
  finished: "Nothing finished yet.",
  all: "Nothing queued yet.",
};

// The filter is remembered between launches; a broken or missing entry is the default.
const VIEW_KEY = "perihelion.away.view";
function loadView(): { show: Show; project: string } {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}");
    return { show: SHOWS.some((s) => s.show === v.show) ? v.show : "all", project: typeof v.project === "string" ? v.project : "" };
  } catch {
    return { show: "all", project: "" };
  }
}

const ACTION_LABEL: Record<Action, string> = { accept: "Accept", discard: "Discard", retry: "Try again", cancel: "Cancel", delete: "Remove" };

const CONFIRM: Partial<Record<Action, (t: Task) => { text: string; ok: string }>> = {
  accept: (t) => ({ text: `Merge ${t.branch} into ${t.base} in ${t.project} on the PC?${t.status === "failed" ? " It wasn't reviewed." : ""}`, ok: "Merge" }),
  discard: () => ({ text: "Delete this branch and its changes?", ok: "Discard" }),
  retry: (t) => ({ text: t.status === "done" || t.status === "needs-you" || t.branch ? "Throw this attempt away and queue the task again?" : "Queue it again?", ok: "Try again" }),
  delete: (t) => (t.branch ? { text: "Remove it and delete its branch?", ok: "Remove" } : undefined) as { text: string; ok: string },
  cancel: (t) => ({ text: t.status === "running" ? "Stop it now? Its work so far is thrown away." : "Take it out of the queue?", ok: "Cancel task" }),
};

export function AwayView() {
  const { state, error } = useAway();
  useEffect(() => watchAway(), []);
  const [view, setView] = useState(loadView);
  const changeView = (next: Partial<typeof view>) => {
    const v = { ...view, ...next };
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(v));
    } catch {
      // Not remembered this time; the filter still applies.
    }
  };
  const all = state?.tasks ?? [];
  const projects = [...new Set(all.map((t) => t.project))].sort();
  const project = projects.includes(view.project) ? view.project : "";
  const { tasks, counts } = visibleTasks(all, view.show, project);

  const change = async (mode: Mode) => {
    try {
      setAway(await setMode(mode));
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e), "error");
    }
  };

  return (
    <div className="away">
      <div className="away-mode" role="radiogroup" aria-label="When the PC works">
        {MODES.map((m) => (
          <button key={m.mode} type="button" role="radio" aria-checked={state?.mode === m.mode} className={state?.mode === m.mode ? "on" : ""} onClick={() => void change(m.mode)} disabled={!state}>
            {m.label}
          </button>
        ))}
      </div>
      {state && <p className="away-note">{modeNote(state)}</p>}
      {error && <p className="away-error">{error}</p>}
      <AddTask />
      {all.length > 0 && (
        <div className="away-filter">
          <div className="away-mode" role="radiogroup" aria-label="Show tasks">
            {SHOWS.map((s) => (
              <button key={s.show} type="button" role="radio" aria-checked={view.show === s.show} className={view.show === s.show ? "on" : ""} onClick={() => changeView({ show: s.show })}>
                {s.label}
                {counts[s.show] > 0 && <span className="away-count">{counts[s.show]}</span>}
              </button>
            ))}
          </div>
          {projects.length > 1 && (
            <select value={project} onChange={(e) => changeView({ project: e.target.value })} aria-label="Project">
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {state && !tasks.length && <div className="sidebar-empty">{EMPTY[view.show]}</div>}
      <ul className="away-tasks">
        {tasks.map((t) => (
          <TaskRow key={t.id} t={t} />
        ))}
      </ul>
    </div>
  );
}

function AddTask() {
  const root = useStore((s) => s.root);
  const [projects, setProjects] = useState<RemoteProject[]>([]);
  const [project, setProject] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void remoteProjects().then(
      (list) => {
        setProjects(list);
        // The remote folder you have open, else the last one you used.
        const here = isRemote(root) ? parseRemote(root).project : null;
        let last: string | null = null;
        try {
          last = localStorage.getItem("away.project");
        } catch {
          /* not critical */
        }
        const pick = [here, last].find((p) => p && list.some((x) => x.id === p)) ?? list[0]?.id ?? "";
        setProject(pick);
      },
      () => setProjects([]),
    );
  }, [root]);

  const submit = async () => {
    if (!text.trim() || !project) return;
    setBusy(true);
    try {
      await addTask(project, text);
      try {
        localStorage.setItem("away.project", project);
      } catch {
        /* not critical */
      }
      setText("");
      await refreshAway();
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="away-add"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project on the PC">
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <textarea
        rows={3}
        value={text}
        maxLength={8000}
        placeholder="A task for the PC, e.g. Add a test for the vote tally when everyone abstains"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (isSubmitKey(e)) void submit();
        }}
      />
      <button type="submit" className="primary" disabled={busy || !text.trim() || !project}>
        Add to queue
      </button>
    </form>
  );
}

function TaskRow({ t }: { t: Task }) {
  const [busy, setBusy] = useState(false);
  const run = async (a: Action) => {
    const c = CONFIRM[a]?.(t);
    if (c && !(await ask(c.text, { title: "Away", kind: "warning", okLabel: c.ok, cancelLabel: "Back" }))) return;
    setBusy(true);
    try {
      setAway(await act(t.id, a));
      if (a === "accept") toast(`Merged into ${t.base} on the PC.`);
    } catch (e) {
      toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setBusy(false);
    }
  };
  const when = t.finished ? `finished ${ago(t.finished)}` : t.status === "running" && t.started ? `started ${ago(t.started)}` : `added ${ago(t.created)}`;
  const showDiff = !!t.branch && t.status !== "accepted" && t.status !== "discarded";
  return (
    <li className={`away-task s-${t.status}`}>
      <div className="away-task-head">
        <span className="away-status">{t.status === "running" && t.stage ? t.stage : STATUS_LABEL[t.status]}</span>
        <span className="away-project">{t.project}</span>
        <span className="away-when" title={new Date(t.created).toLocaleString()}>
          {when}
        </span>
      </div>
      <p className="away-text">{t.text}</p>
      {t.verdict === "fixed" && <p className="away-meta">Claude finished it after the local model's rounds.</p>}
      {t.notes && <p className="away-notes">{t.notes}</p>}
      {t.error && <p className="away-error">{t.error}</p>}
      {!!t.rounds?.length && (
        <p className="away-meta">
          {t.rounds.map((r) => `${ROUND_LABEL[r.who] ?? r.who}${r.verdict ? ` (${r.verdict})` : ""} ${duration(r.seconds)}`).join(" · ")}
        </p>
      )}
      {t.branch && (
        <p className="away-meta">
          {t.branch}
          {t.pushed ? ", pushed" : ""}
          {t.changed ? `, ${t.changed} file${t.changed === 1 ? "" : "s"}` : ""}
        </p>
      )}
      <div className="away-actions">
        {showDiff && (
          <button type="button" onClick={() => openView("away.diff", `Away: ${t.project}`, { id: t.id, kind: "diff" })}>
            Changes
          </button>
        )}
        {t.status !== "queued" && (
          <button type="button" onClick={() => openView("away.diff", `Away log: ${t.project}`, { id: t.id, kind: "log" })}>
            Log
          </button>
        )}
        {actionsFor(t).map((a) => (
          <button key={a} type="button" className={a === "accept" ? "primary" : ""} disabled={busy} onClick={() => void run(a)}>
            {ACTION_LABEL[a]}
          </button>
        ))}
      </div>
    </li>
  );
}

/** The badge: tasks waiting for you. */
export function AwayBadge() {
  const { state } = useAway();
  const n = state ? waiting(state.tasks) : 0;
  return n ? <span className="activity-badge">{n}</span> : null;
}
