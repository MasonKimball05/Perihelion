// Interactive rebase as a list instead of a text file: your commits, oldest
// first (the order git replays them), each with an action. Drag rows (or use
// the arrows) to reorder; reword and squash get a message box right there.
// "Start rebase" hands the plan to src-tauri/src/rebase.rs, which runs it
// without ever opening an editor. If it stops on a conflict, the Source
// Control banner (Continue / Skip / Abort) and the conflict editor take over.

import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import type { ViewTab } from "../../moduleApi";
import { toast, update } from "../../store";
import { openView, refreshGit } from "../../workspace";
import { timeAgo } from "../repos/flags";
import { refreshGitInfo } from "./git";
import { getScm, refreshScm, useScm } from "./state";

export type RebaseAction = "pick" | "reword" | "squash" | "fixup" | "drop";

export interface PlanCommit {
  sha: string;
  short: string;
  author: string;
  date: number;
  subject: string;
  message: string;
  pushed: boolean;
}

interface Plan {
  base: string;
  branch: string | null;
  upstream: string | null;
  commits: PlanCommit[];
  choices: { base: string; label: string }[];
}

export interface Row {
  commit: PlanCommit;
  action: RebaseAction;
  /** Reword: the new message. Group head with squashes: the combined message. */
  message: string | null;
}

const ACTIONS: { id: RebaseAction; label: string; hint: string }[] = [
  { id: "pick", label: "Pick", hint: "Keep the commit as it is" },
  { id: "reword", label: "Reword", hint: "Keep it, change its message" },
  { id: "squash", label: "Squash", hint: "Fold into the commit above, combining messages" },
  { id: "fixup", label: "Fixup", hint: "Fold into the commit above, dropping this message" },
  { id: "drop", label: "Drop", hint: "Remove the commit" },
];

export async function openRebaseEditor() {
  if (getScm() === undefined) await refreshScm(); // e.g. from --command at startup
  const s = getScm();
  if (!s) return toast("This folder isn't a git repository.", "error");
  if (s.operation) return toast(`Finish or abort the ${s.operation.kind} in progress first.`);
  openView("scm.rebase", `Rebase ${s.branch ?? "HEAD"}`, { top: s.top });
}

/** The commit each row folds into: the nearest kept row above it. */
export function groupHead(rows: Row[], i: number): number | null {
  for (let j = i - 1; j >= 0; j--) {
    if (rows[j].action === "drop") continue;
    if (rows[j].action === "pick" || rows[j].action === "reword") return j;
  }
  return null;
}

/** git's default combined message for a group: the head's and each squash's, in order. */
export function combinedMessage(rows: Row[], head: number): string {
  const parts = [rows[head].commit.message];
  for (let j = head + 1; j < rows.length; j++) {
    const a = rows[j].action;
    if (a === "drop") continue;
    if (a !== "squash" && a !== "fixup") break;
    if (a === "squash") parts.push(rows[j].commit.message);
  }
  return parts.join("\n\n");
}

/** Does row `head` start a group with at least one squash in it? */
export function hasSquash(rows: Row[], head: number): boolean {
  for (let j = head + 1; j < rows.length; j++) {
    const a = rows[j].action;
    if (a === "drop") continue;
    if (a === "squash") return true;
    if (a !== "fixup") return false;
  }
  return false;
}

/** What's wrong with the plan, or null. */
export function problem(rows: Row[]): string | null {
  const kept = rows.filter((r) => r.action !== "drop");
  if (!kept.length) return null;
  if (kept[0].action === "squash" || kept[0].action === "fixup") return "The first kept commit can't be squash or fixup: there's nothing above it to fold into.";
  const empty = rows.find((r) => r.action === "reword" && !r.message?.trim());
  if (empty) return `Write a message for ${empty.commit.short}.`;
  return null;
}

/** True if running the plan would change nothing. */
export function unchanged(rows: Row[], original: PlanCommit[]): boolean {
  return rows.every((r, i) => r.action === "pick" && r.commit.sha === original[i]?.sha && r.message === null);
}

/**
 * Would the plan rewrite a pushed commit? Rows before the first change stay
 * exactly as they are (git leaves them alone); everything after is rewritten.
 */
export function rewritesPushed(rows: Row[], original: PlanCommit[]): boolean {
  let first = rows.findIndex((r, i) => r.action !== "pick" || r.commit.sha !== original[i]?.sha || r.message !== null);
  if (first < 0) return false;
  return original.slice(first).some((c) => c.pushed);
}

/** The steps Rust expects: messages only where they matter. */
export function toSteps(rows: Row[]) {
  return rows.map((r, i) => {
    let message: string | null = null;
    if (r.action === "reword") message = r.message;
    else if (r.action === "pick" && hasSquash(rows, i)) message = r.message ?? combinedMessage(rows, i);
    return { sha: r.commit.sha, action: r.action, message };
  });
}

export function RebaseEditor({ tab }: { tab: ViewTab; active: boolean }) {
  const top = tab.props.top;
  const scm = useScm();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [base, setBase] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null);

  const load = (b: string | null) => {
    setError(null);
    invoke<Plan>("git_rebase_plan", { top, base: b })
      .then((p) => {
        setPlan(p);
        setBase(p.base);
        setRows(p.commits.map((commit) => ({ commit, action: "pick", message: null })));
      })
      .catch((e) => setError(String(e)));
  };
  useEffect(() => load(null), [top]);

  const pushed = rows.filter((r) => r.commit.pushed);
  const issue = useMemo(() => problem(rows), [rows]);
  const same = plan ? unchanged(rows, plan.commits) : true;
  const paused = !!scm?.operation;

  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= rows.length || from === to) return;
    setRows((rs) => {
      const next = rs.slice();
      const [r] = next.splice(from, 1);
      next.splice(to, 0, r);
      return next;
    });
  };
  const setAction = (i: number, action: RebaseAction) => {
    const r = rows[i];
    setRow(i, { action, message: action === "reword" ? (r.message ?? r.commit.message) : r.action === "reword" ? null : r.message });
  };

  const start = async () => {
    if (!plan || issue || same) return;
    if (rewritesPushed(rows, plan.commits)) {
      const ok = await ask(
        `${pushed.length} of these commits ${pushed.length === 1 ? "is" : "are"} already in ${plan.upstream}. Rewriting them means force-pushing afterwards, and anyone who pulled them will have to repair their copy. Rebase anyway?`,
        { title: "Rewrite pushed commits", kind: "warning", okLabel: "Rebase anyway" },
      );
      if (!ok) return;
    }
    setBusy(true);
    try {
      await invoke("git_rebase_run", { top, base: plan.base, steps: toSteps(rows) });
      toast(`Rebased ${plan.branch ?? "HEAD"}.`);
      load(plan.base === "" ? "" : null);
    } catch (e) {
      await refreshScm();
      if (getScm()?.operation) {
        toast("The rebase stopped on a conflict. Resolve it, stage the file, then Continue in Source Control.", "info");
        update({ sidebar: "scm", sidebarVisible: true });
      } else toast(`Rebase failed: ${String(e).replace(/^Error: /, "")}`, "error");
    } finally {
      setBusy(false);
      await refreshScm();
      refreshGit();
      refreshGitInfo();
    }
  };

  const kept = rows.filter((r) => r.action !== "drop" && r.action !== "squash" && r.action !== "fixup").length;

  return (
    <div className="rebase-tab">
      <div className="rebase-head">
        <div className="rebase-title">
          <strong>Interactive rebase</strong>
          <span className="muted">{plan?.branch ?? "detached HEAD"}</span>
        </div>
        <label className="rebase-base">
          <span className="muted">Commits:</span>
          <select value={base ?? ""} onChange={(e) => load(e.target.value)} disabled={busy || !plan}>
            {plan?.choices.map((c) => (
              <option key={c.base || "root"} value={c.base}>
                {c.label}
              </option>
            ))}
            {plan && !plan.choices.some((c) => c.base === base) && <option value={base ?? ""}>Custom base {base?.slice(0, 7)}</option>}
          </select>
        </label>
        <span className="spacer" />
        <button className="link" disabled={busy} onClick={() => load(base)}>
          Reset
        </button>
        <button className="diff-action" disabled={busy || paused || !!issue || same || !rows.length} onClick={start} title={same ? "Change something first" : issue ?? ""}>
          {busy ? "Rebasing…" : "Start rebase"}
        </button>
      </div>
      {paused && <div className="rebase-note warn">A {scm?.operation?.kind} is in progress. Finish it (Source Control → Continue) or abort it first.</div>}
      {error && <div className="rebase-note error-text">{error}</div>}
      {pushed.length > 0 && (
        <div className="rebase-note warn">
          {pushed.length} of these commits {pushed.length === 1 ? "is" : "are"} already pushed to {plan?.upstream}. Changing them rewrites shared history: you'll need to force-push.
        </div>
      )}
      {issue && <div className="rebase-note error-text">{issue}</div>}
      {plan && !rows.length && !error && <div className="rebase-note muted">No commits after that base. Pick an earlier one above.</div>}
      {rows.length > 0 && <div className="rebase-hint muted">Oldest first, the order git replays them. Drag to reorder. Squash and fixup fold a commit into the one above it.</div>}
      <div className="rebase-list" onDragEnd={() => setDrag(null)}>
        {rows.map((r, i) => {
          const head = r.action === "squash" || r.action === "fixup" ? groupHead(rows, i) : null;
          const showCombined = r.action === "pick" && hasSquash(rows, i);
          return (
            <div
              key={r.commit.sha}
              className={`rebase-row act-${r.action}${drag?.from === i ? " dragging" : ""}${drag && drag.over === i && drag.from !== i ? (drag.from < i ? " drop-below" : " drop-above") : ""}`}
              draggable={!busy}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", r.commit.sha);
                setDrag({ from: i, over: null });
              }}
              onDragOver={(e) => {
                if (!drag) return;
                e.preventDefault();
                if (drag.over !== i) setDrag({ ...drag, over: i });
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (drag) move(drag.from, i);
                setDrag(null);
              }}
            >
              <div className="rebase-line">
                <span className="rebase-grip" title="Drag to reorder">
                  ⋮⋮
                </span>
                <select className="rebase-action" value={r.action} onChange={(e) => setAction(i, e.target.value as RebaseAction)} disabled={busy}>
                  {ACTIONS.map((a) => (
                    <option key={a.id} value={a.id} title={a.hint}>
                      {a.label}
                    </option>
                  ))}
                </select>
                <code className="rebase-sha">{r.commit.short}</code>
                <span className="rebase-subject" title={r.commit.message}>
                  {r.action === "reword" && r.message ? r.message.split("\n")[0] : r.commit.subject}
                </span>
                {head !== null && <span className="rebase-into muted">into {rows[head].commit.short}</span>}
                {r.commit.pushed && (
                  <span className="rebase-pushed" title={`Already in ${plan?.upstream}`}>
                    pushed
                  </span>
                )}
                <span className="rebase-meta muted">
                  {r.commit.author}, {timeAgo(r.commit.date)}
                </span>
                <span className="rebase-move">
                  <button className="icon-btn small" title="Move up" disabled={busy || i === 0} onClick={() => move(i, i - 1)}>
                    ↑
                  </button>
                  <button className="icon-btn small" title="Move down" disabled={busy || i === rows.length - 1} onClick={() => move(i, i + 1)}>
                    ↓
                  </button>
                </span>
              </div>
              {r.action === "reword" && (
                <textarea
                  className="rebase-message"
                  rows={Math.min(8, Math.max(2, (r.message ?? "").split("\n").length))}
                  value={r.message ?? ""}
                  placeholder="New commit message"
                  onChange={(e) => setRow(i, { message: e.target.value })}
                />
              )}
              {showCombined && (
                <div className="rebase-combined">
                  <span className="muted">Message for the combined commit</span>
                  <textarea
                    className="rebase-message"
                    rows={Math.min(10, Math.max(3, (r.message ?? combinedMessage(rows, i)).split("\n").length))}
                    value={r.message ?? combinedMessage(rows, i)}
                    onChange={(e) => setRow(i, { message: e.target.value })}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
      {rows.length > 0 && (
        <div className="rebase-foot muted">
          {rows.length} commit{rows.length === 1 ? "" : "s"} → {kept} after the rebase
          {plan?.base ? ` · onto ${plan.base.slice(0, 7)}` : " · from the first commit"}
        </div>
      )}
    </div>
  );
}
