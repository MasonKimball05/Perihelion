// The Source Control sidebar: commit message, then conflicts, staged changes
// and unstaged changes. Click a file to see its diff; the row buttons stage,
// unstage, discard or open it.

import { useEffect, useRef, useState } from "react";
import { BranchesSection, OperationBanner, PullRequestsSection, StashesSection, SyncBar } from "./GitPanels";
import { branchPicker, refreshGitInfo, refreshPullRequests } from "./git";
import { ask } from "@tauri-apps/plugin-dialog";
import * as api from "../../api";
import { basename } from "../../api";
import { toast, useStore } from "../../store";
import { openFile, openView } from "../../workspace";
import { Icon, ICONS } from "../../ui/Icon";
import { dismissReview, reviewChanges, useReview } from "./review";
import { ReviewBox } from "./ReviewBox";
import { writeCommitMessage } from "./commitMessage";
import type { QuickRun } from "../claude/cli";
import { changeCount, commit, discard, initRepo, lastMessage, refreshScm, stage, unstage, useScm, useScmError, type Change, type ScmStatus } from "./state";
import { displayBinding, isMac, isSubmitKey } from "../../keys";
import { pressable } from "../../ui/pressable";

/** A magnifying glass with a check in it. */
const REVIEW = "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4M8.3 11.2l2 2 3.5-4";

const STATUS_WORD: Record<string, string> = {
  M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", T: "Type changed", U: "Untracked",
};

export function openDiff(s: ScmStatus, c: Change, staged: boolean) {
  openView("scm.diff", `${basename(c.path)} (${staged ? "Staged" : "Working Tree"})`, {
    top: s.top,
    path: c.path,
    staged: staged ? "1" : "0",
    status: c.status,
  });
}

export function ScmView() {
  const s = useScm();
  const error = useScmError();
  const root = useStore((st) => st.root);
  const [message, setMessage] = useState("");
  const [amend, setAmend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState<QuickRun | null>(null);
  const reviewing = useReview()?.running ?? false;
  const box = useRef<HTMLTextAreaElement>(null);

  // Branches and stashes follow every status refresh; pull requests (a
  // network call) load when the repository changes and on demand.
  useEffect(() => {
    if (s) refreshGitInfo();
  }, [s]);
  useEffect(() => {
    if (s?.top) refreshPullRequests();
  }, [s?.top]);

  if (!root) return <div className="sidebar-empty">Open a folder to see its changes.</div>;
  if (s === undefined) {
    return error ? (
      <div className="sidebar-empty">
        <p className="error-text">Couldn't read git status: {error}</p>
        <button className="link" onClick={() => refreshScm()}>
          Try again
        </button>
      </div>
    ) : (
      <div className="sidebar-empty">Reading git status…</div>
    );
  }
  if (s === null) {
    return (
      <div className="sidebar-empty">
        <p>This folder isn't a git repository.</p>
        <button className="primary" onClick={() => initRepo().catch((e) => toast(String(e), "error"))}>
          Initialize repository
        </button>
      </div>
    );
  }

  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy(false);
    }
  };

  async function onCommit() {
    if (!s) return;
    if (!message.trim()) {
      box.current?.focus();
      return toast("Write a commit message first.");
    }
    let stageAll = false;
    if (!s.staged.length && !amend) {
      if (!s.changes.length) return toast("There's nothing to commit.");
      // VS Code's "smart commit": offer to stage everything.
      stageAll = await ask(`Nothing is staged. Stage all ${s.changes.length} changes and commit them?`, {
        title: "Commit",
        okLabel: "Stage all and commit",
        cancelLabel: "Cancel",
      });
      if (!stageAll) return;
    }
    await run(async () => {
      if (stageAll) await stage();
      const c = await commit(message, amend);
      setMessage("");
      setAmend(false);
      dismissReview();
      toast(`${amend ? "Amended" : "Committed"} ${c.sha}: ${c.summary}`);
    });
  }

  /** Claude writes the message from what's about to be committed (commitMessage.ts). */
  async function onWriteMessage() {
    if (!s) return;
    if (writing) {
      writing.cancel();
      setWriting(null);
      return;
    }
    if (message.trim() && !(await ask("Replace the message you've written with one from Claude?", { title: "Write the message", okLabel: "Replace" }))) return;
    const before = message;
    setMessage("");
    try {
      const { run, done } = await writeCommitMessage(s.top, s.staged.length > 0, (text) => setMessage(text));
      setWriting(run);
      const text = await done;
      setMessage(text || before);
      box.current?.focus();
    } catch (e) {
      setMessage((m) => m || before);
      toast(String(e instanceof Error ? e.message : e), "error");
    } finally {
      setWriting(null);
    }
  }

  async function toggleAmend(on: boolean) {
    setAmend(on);
    // Amending usually means fixing the last message: start from it.
    if (on && !message.trim()) setMessage(await lastMessage().catch(() => ""));
  }

  async function onDiscard(c: Change) {
    if (!s) return;
    if (c.status === "U") {
      const ok = await ask(`Move the untracked file ${c.path} to the Trash?`, { title: "Discard", kind: "warning", okLabel: "Move to Trash" });
      if (ok) await run(async () => (await api.trashPath(`${s.top}/${c.path}`), await refreshScm()));
      return;
    }
    const ok = await ask(`Discard your changes to ${c.path}? This can't be undone.`, { title: "Discard changes", kind: "warning", okLabel: "Discard" });
    if (ok) await run(() => discard([c.path]));
  }

  const count = changeCount(s);
  const where = s.branch ?? "detached HEAD";

  return (
    <div className="scm">
      <div className="scm-branch">
        <button className="scm-branch-pick" title="Switch branch" onClick={branchPicker}>
          <Icon d={ICONS.branch} size={14} />
          <span className="scm-branch-name">{where}</span>
          <Icon d={ICONS.chevronDown} size={12} />
        </button>
        <span className="spacer" />
        <button className="icon-btn" title="Refresh" onClick={() => refreshScm()}>
          <Icon d={ICONS.refresh} size={14} />
        </button>
      </div>
      {error && <div className="scm-error error-text">{error}</div>}
      {!s.initial && <SyncBar s={s} />}
      <OperationBanner s={s} />

      <div className="scm-commit">
        <textarea
          ref={box}
          value={message}
          rows={Math.min(8, Math.max(2, message.split("\n").length))}
          placeholder={writing ? "Claude is reading the changes…" : `Message (${displayBinding(isMac ? "Mod-↩" : "Mod-Enter")} to commit on ${where})`}
          spellCheck
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (isSubmitKey(e)) {
              e.preventDefault();
              onCommit();
            }
          }}
        />
        <div className="scm-commit-row">
          <button className="primary scm-commit-btn" disabled={busy || (!count && !amend)} onClick={onCommit}>
            {amend ? "Amend last commit" : s.staged.length ? `Commit ${s.staged.length} file${s.staged.length === 1 ? "" : "s"}` : "Commit"}
          </button>
          <button
            className={`icon-btn scm-write${writing ? " active" : ""}`}
            title={writing ? "Stop writing" : `Have Claude write the message from the ${s.staged.length ? "staged changes" : "changes"} (your subscription, the quick model)`}
            disabled={busy || (!count && !writing)}
            onClick={() => void onWriteMessage()}
          >
            <Icon d={writing ? ICONS.stop : ICONS.sparkle} size={14} />
          </button>
          <button
            className={`icon-btn${reviewing ? " active" : ""}`}
            title={reviewing ? "Stop the review" : `Have Claude review the ${s.staged.length ? "staged changes" : "changes"} (your subscription, the review model)`}
            disabled={busy || (!count && !reviewing)}
            onClick={() => (reviewing ? dismissReview() : void reviewChanges(s.top, s.staged.length > 0))}
          >
            <Icon d={reviewing ? ICONS.stop : REVIEW} size={14} />
          </button>
          {!s.initial && (
            <label className="scm-amend" title="Replace the last commit instead of adding a new one">
              <input type="checkbox" checked={amend} onChange={(e) => toggleAmend(e.target.checked)} /> Amend
            </label>
          )}
        </div>
      </div>

      <ReviewBox top={s.top} />

      <div className="scm-lists">
        {count === 0 && (
          <div className="sidebar-empty">
            <p>No changes. Everything is committed{s.ahead ? `; ${s.ahead} commit${s.ahead === 1 ? " is" : "s are"} not pushed yet` : ""}.</p>
          </div>
        )}
        {s.conflicts.length > 0 && (
          <Group title="Merge conflicts" items={s.conflicts}>
            {(c) => (
              <Row key={c.path} c={c} tone="conflict" onOpen={() => openFile(`${s.top}/${c.path}`)}>
                <button className="icon-btn" title="Mark resolved (stage)" disabled={busy} onClick={() => run(() => stage([c.path]))}>
                  <Icon d={ICONS.plus} size={14} />
                </button>
              </Row>
            )}
          </Group>
        )}
        {s.staged.length > 0 && (
          <Group
            title="Staged changes"
            items={s.staged}
            action={
              <button className="icon-btn" title="Unstage all" disabled={busy} onClick={() => run(() => unstage())}>
                <Icon d={ICONS.minus} size={14} />
              </button>
            }
          >
            {(c) => (
              <Row key={`s:${c.path}`} c={c} onOpen={() => openDiff(s, c, true)}>
                <button className="icon-btn" title="Open file" onClick={() => openFile(`${s.top}/${c.path}`)}>
                  <Icon d={ICONS.files} size={14} />
                </button>
                <button className="icon-btn" title="Unstage" disabled={busy} onClick={() => run(() => unstage([c.path]))}>
                  <Icon d={ICONS.minus} size={14} />
                </button>
              </Row>
            )}
          </Group>
        )}
        {s.changes.length > 0 && (
          <Group
            title="Changes"
            items={s.changes}
            action={
              <button className="icon-btn" title="Stage all" disabled={busy} onClick={() => run(() => stage())}>
                <Icon d={ICONS.plus} size={14} />
              </button>
            }
          >
            {(c) => (
              <Row key={`w:${c.path}`} c={c} onOpen={() => openDiff(s, c, false)}>
                {c.status !== "D" && (
                  <button className="icon-btn" title="Open file" onClick={() => openFile(`${s.top}/${c.path}`)}>
                    <Icon d={ICONS.files} size={14} />
                  </button>
                )}
                <button className="icon-btn" title={c.status === "U" ? "Move to Trash" : "Discard changes"} disabled={busy} onClick={() => onDiscard(c)}>
                  <Icon d={ICONS.undo} size={14} />
                </button>
                <button className="icon-btn" title="Stage" disabled={busy} onClick={() => run(() => stage([c.path]))}>
                  <Icon d={ICONS.plus} size={14} />
                </button>
              </Row>
            )}
          </Group>
        )}
        {!s.initial && <BranchesSection />}
        <StashesSection />
        {!s.initial && <PullRequestsSection s={s} />}
      </div>
    </div>
  );
}

function Group({ title, items, action, children }: { title: string; items: Change[]; action?: React.ReactNode; children: (c: Change) => React.ReactNode }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="scm-group">
      <div className="scm-group-head" {...pressable(() => setOpen(!open), { expanded: open })}>
        <span className={`twisty ${open ? "open" : ""}`}>
          <Icon d={ICONS.chevron} size={12} />
        </span>
        <span className="scm-group-title">{title}</span>
        <span className="badge">{items.length}</span>
        <span className="spacer" />
        <span className="scm-group-actions" onClick={(e) => e.stopPropagation()}>
          {action}
        </span>
      </div>
      {open && items.map(children)}
    </section>
  );
}

function Row({ c, tone, onOpen, children }: { c: Change; tone?: string; onOpen: () => void; children: React.ReactNode }) {
  const slash = c.path.lastIndexOf("/");
  const dir = slash > 0 ? c.path.slice(0, slash) : "";
  return (
    <div className={`scm-row git-${tone === "conflict" ? "conflict" : c.status}`} {...pressable(onOpen)} title={`${STATUS_WORD[c.status] ?? c.status}: ${c.path}${c.origPath ? ` (from ${c.origPath})` : ""}`}>
      <span className="scm-name">{basename(c.path)}</span>
      <span className="scm-dir">{dir}</span>
      <span className="scm-actions" onClick={(e) => e.stopPropagation()}>
        {children}
      </span>
      <span className="git-code">{tone === "conflict" ? "!" : c.status}</span>
    </div>
  );
}
