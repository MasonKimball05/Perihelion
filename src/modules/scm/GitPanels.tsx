// The parts of the Source Control panel beyond changed files: the sync bar,
// the "merge/rebase in progress" banner, branches, stashes and pull requests.

import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Icon, ICONS } from "../../ui/Icon";
import { timeAgo } from "../repos/flags";
import type { ScmStatus } from "./state";
import { openRebaseEditor } from "./RebaseEditor";
import { pressable } from "../../ui/pressable";
import {
  abortOp,
  applyStash,
  checkoutPr,
  continueOp,
  createBranch,
  createPullRequest,
  deleteBranch,
  dropStash,
  fetchAll,
  mergeInto,
  mergePr,
  pull,
  push,
  rebaseOnto,
  refreshPullRequests,
  renameBranch,
  skipOp,
  stashChanges,
  switchTo,
  sync,
  undoLastCommit,
  useGit,
  type Branch,
  type PullRequest,
} from "./git";

/** Fetch / pull / push, plus a menu of less common actions. */
export function SyncBar({ s }: { s: ScmStatus }) {
  const g = useGit();
  const [menu, setMenu] = useState(false);
  const me = g.branches.find((b) => b.current);
  const published = !!me?.upstream;
  const busy = g.busy;
  const items: [string, () => unknown, boolean?][] = [
    ["Pull (rebase my commits on top)", () => pull(true), !published],
    ["Push", () => push(), false],
    ["Force push (with lease)…", () => push(true), !published],
    ["Fetch from all remotes", fetchAll, false],
    ["New branch…", () => createBranch(), false],
    ["Stash changes…", stashChanges, !(s.changes.length || s.staged.length)],
    ["Undo last commit…", undoLastCommit, s.initial],
    ["Interactive rebase…", () => openRebaseEditor(), s.initial || !!s.operation],
    ["Create pull request…", createPullRequest, s.initial],
  ];
  return (
    <div className="git-sync">
      <button className="git-sync-main" disabled={!!busy} onClick={sync} title={published ? "Pull new commits, then push yours" : "Publish this branch to the remote"}>
        <Icon d={busy ? ICONS.refresh : published ? ICONS.sync : ICONS.upload} size={14} />
        <span>{busy ? `${busy}…` : published ? "Sync" : "Publish branch"}</span>
        {published && (s.behind > 0 || s.ahead > 0) && (
          <span className="git-counts">
            {s.behind > 0 && <span title="Commits to pull">↓{s.behind}</span>}
            {s.ahead > 0 && <span title="Commits to push">↑{s.ahead}</span>}
          </span>
        )}
      </button>
      <button className="icon-btn" title="Fetch" disabled={!!busy} onClick={fetchAll}>
        <Icon d={ICONS.refresh} size={14} />
      </button>
      <button className="icon-btn" title="Pull" disabled={!!busy || !published} onClick={() => pull()}>
        <Icon d={ICONS.download} size={14} />
      </button>
      <button className="icon-btn" title="Push" disabled={!!busy} onClick={() => push()}>
        <Icon d={ICONS.upload} size={14} />
      </button>
      <div className="git-menu-wrap">
        <button className="icon-btn" title="More git actions" onClick={() => setMenu(!menu)}>
          <Icon d={ICONS.more} size={14} />
        </button>
        {menu && (
          <>
            <div className="git-menu-catch" onClick={() => setMenu(false)} />
            <div className="context-menu git-menu">
              {items.map(([label, run, disabled]) => (
                <button
                  key={label}
                  disabled={disabled || !!busy}
                  onClick={() => {
                    setMenu(false);
                    run();
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Shown while a merge, rebase or cherry-pick is paused. */
export function OperationBanner({ s }: { s: ScmStatus }) {
  const busy = useGit().busy; // hooks first, before any early return
  const op = s.operation;
  if (!op) return null;
  const waiting = s.conflicts.length;
  const what =
    op.kind === "rebase"
      ? `Rebasing ${op.head ?? "your branch"} onto ${op.ontoName ?? op.onto ?? "another branch"}${op.step && op.total ? `, commit ${op.step} of ${op.total}` : ""}`
      : op.kind === "merge"
        ? `Merging ${op.head ?? "a branch"} into ${op.branch ?? "your branch"}`
        : op.kind === "cherry-pick"
          ? `Cherry-picking ${op.head ?? "a commit"} onto ${op.branch ?? "your branch"}`
          : `Reverting ${op.head ?? "a commit"}`;
  return (
    <div className="git-op">
      <div className="git-op-title">{what}</div>
      <div className="git-op-hint">
        {waiting
          ? `${waiting} file${waiting === 1 ? " has" : "s have"} conflicts: both sides changed the same lines. Open each file, choose which version to keep in every highlighted block, save, then stage it (+).`
          : "All conflicts are resolved and staged. Continue to finish."}
      </div>
      <div className="git-op-actions">
        <button className="primary" disabled={!!waiting || !!busy} onClick={continueOp}>
          Continue
        </button>
        {op.kind !== "merge" && (
          <button disabled={!!busy} onClick={skipOp} title="Drop this commit and go on">
            Skip
          </button>
        )}
        <button className="git-op-abort" disabled={!!busy} onClick={abortOp}>
          Abort
        </button>
      </div>
    </div>
  );
}

function Section({ title, count, children, defaultOpen = true, action }: { title: string; count?: number; children: React.ReactNode; defaultOpen?: boolean; action?: React.ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="scm-group">
      <div className="scm-group-head" {...pressable(() => setOpen(!open), { expanded: open })}>
        <span className={`twisty ${open ? "open" : ""}`}>
          <Icon d={ICONS.chevron} size={12} />
        </span>
        <span className="scm-group-title">{title}</span>
        {count !== undefined && <span className="badge">{count}</span>}
        <span className="spacer" />
        <span className="scm-group-actions" onClick={(e) => e.stopPropagation()}>
          {action}
        </span>
      </div>
      {open && children}
    </section>
  );
}

function BranchRow({ b, busy }: { b: Branch; busy: boolean }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const actions: [string, () => unknown, boolean?][] = b.remote
    ? [
        ["Check out (tracking branch)", () => switchTo(b)],
        ["Merge into current branch…", () => mergeInto(b)],
        ["Rebase current branch onto this…", () => rebaseOnto(b)],
        ["New branch from here…", () => createBranch(b.name)],
      ]
    : [
        ["Switch to", () => switchTo(b), b.current],
        ["New branch from here…", () => createBranch(b.name)],
        ["Merge into current branch…", () => mergeInto(b), b.current],
        ["Rebase current branch onto this…", () => rebaseOnto(b), b.current],
        ["Rename…", () => renameBranch(b)],
        ["Delete…", () => deleteBranch(b), b.current],
      ];
  return (
    <>
      <div
        className={`git-branch ${b.current ? "current" : ""}`}
        title={`${b.name}${b.upstream ? ` → ${b.upstream}` : ""}\n${b.sha} ${b.subject}`}
        onDoubleClick={() => !b.current && !busy && switchTo(b)}
        onContextMenu={(e) => (e.preventDefault(), setMenu({ x: e.clientX, y: e.clientY }))}
      >
        <span className="git-branch-dot">{b.current ? "●" : ""}</span>
        <span className="git-branch-name">{b.name}</span>
        {b.gone && <span className="git-tag warn" title="Deleted on the remote">gone</span>}
        {!b.remote && b.ahead > 0 && <span className="git-tag" title="Commits not pushed">↑{b.ahead}</span>}
        {!b.remote && b.behind > 0 && <span className="git-tag" title="Commits to pull">↓{b.behind}</span>}
        <span className="git-branch-when">{b.date ? timeAgo(b.date) : ""}</span>
        <span className="scm-actions git-branch-actions">
          {!b.current && (
            <button className="icon-btn" title="Switch to this branch" disabled={busy} onClick={() => switchTo(b)}>
              <Icon d={ICONS.check} size={13} />
            </button>
          )}
          <button className="icon-btn" title="More" onClick={(e) => setMenu({ x: e.clientX, y: e.clientY })}>
            <Icon d={ICONS.more} size={13} />
          </button>
        </span>
      </div>
      {menu && (
        <>
          <div className="git-menu-catch" onClick={() => setMenu(null)} />
          <div className="context-menu" style={{ left: menu.x, top: menu.y }}>
            {actions.map(([label, run, disabled]) => (
              <button
                key={label}
                disabled={disabled || busy}
                className={label.startsWith("Delete") ? "danger" : ""}
                onClick={() => {
                  setMenu(null);
                  run();
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}

export function BranchesSection() {
  const g = useGit();
  const local = g.branches.filter((b) => !b.remote);
  const remote = g.branches.filter((b) => b.remote);
  const busy = !!g.busy;
  return (
    <>
      <Section
        title="Branches"
        count={local.length}
        action={
          <button className="icon-btn" title="New branch" onClick={() => createBranch()}>
            <Icon d={ICONS.plus} size={14} />
          </button>
        }
      >
        {local.map((b) => (
          <BranchRow key={b.name} b={b} busy={busy} />
        ))}
      </Section>
      {remote.length > 0 && (
        <Section title="Remote branches" count={remote.length} defaultOpen={false}>
          {remote.map((b) => (
            <BranchRow key={b.name} b={b} busy={busy} />
          ))}
        </Section>
      )}
    </>
  );
}

export function StashesSection() {
  const g = useGit();
  if (!g.stashes.length) return null;
  return (
    <Section title="Stashes" count={g.stashes.length}>
      {g.stashes.map((s) => (
        <div key={s.id} className="git-stash" title={`${s.id}: ${s.message}`}>
          <span className="git-stash-msg">{s.message.replace(/^On [^:]+: /, "")}</span>
          <span className="git-branch-when">{s.when}</span>
          <span className="scm-actions">
            <button className="icon-btn" title="Apply and remove (pop)" disabled={!!g.busy} onClick={() => applyStash(s, true)}>
              <Icon d={ICONS.download} size={13} />
            </button>
            <button className="icon-btn" title="Apply and keep" disabled={!!g.busy} onClick={() => applyStash(s, false)}>
              <Icon d={ICONS.check} size={13} />
            </button>
            <button className="icon-btn" title="Drop" disabled={!!g.busy} onClick={() => dropStash(s)}>
              <Icon d={ICONS.trash} size={13} />
            </button>
          </span>
        </div>
      ))}
    </Section>
  );
}

const CHECK_ICON: Record<PullRequest["checks"], [string, string]> = {
  passing: ["✓", "Checks passing"],
  failing: ["✕", "Checks failing"],
  pending: ["◌", "Checks running"],
  none: ["", ""],
};

function PrRow({ pr, current }: { pr: PullRequest; current: boolean }) {
  const g = useGit();
  const [icon, label] = CHECK_ICON[pr.checks];
  const review = pr.reviewDecision === "APPROVED" ? "Approved" : pr.reviewDecision === "CHANGES_REQUESTED" ? "Changes requested" : null;
  return (
    <div className={`git-pr ${current ? "current" : ""}`} title={`#${pr.number} ${pr.title}\n${pr.headRefName} → ${pr.baseRefName} by ${pr.author?.login}`}>
      <div className="git-pr-top">
        <span className="git-pr-num">#{pr.number}</span>
        <span className="git-pr-title">{pr.title}</span>
        {icon && (
          <span className={`git-pr-checks ${pr.checks}`} title={label}>
            {icon}
          </span>
        )}
      </div>
      <div className="git-pr-meta">
        {pr.isDraft && <span className="git-tag">Draft</span>}
        {review && <span className={`git-tag ${review === "Approved" ? "ok" : "warn"}`}>{review}</span>}
        <span className="muted">
          {pr.headRefName} → {pr.baseRefName}, {pr.author?.login}
        </span>
      </div>
      <div className="git-pr-actions">
        <button className="link" onClick={() => openUrl(pr.url)}>
          View on GitHub
        </button>
        {!current && (
          <button className="link" disabled={!!g.busy} onClick={() => checkoutPr(pr)}>
            Check out
          </button>
        )}
        {!pr.isDraft && (
          <button className="link" disabled={!!g.busy} onClick={() => mergePr(pr)}>
            Merge…
          </button>
        )}
      </div>
    </div>
  );
}

export function PullRequestsSection({ s }: { s: ScmStatus }) {
  const g = useGit();
  const gh = g.gh;
  const others = g.prs.filter((p) => p.number !== g.currentPr?.number);
  return (
    <Section
      title="Pull requests"
      count={gh?.state === "ready" ? g.prs.length : undefined}
      action={
        <button className="icon-btn" title="Refresh pull requests" onClick={() => refreshPullRequests(true)}>
          <Icon d={ICONS.refresh} size={13} />
        </button>
      }
    >
      {!gh && <div className="git-empty muted">Checking GitHub…</div>}
      {gh && gh.state !== "ready" && (
        <div className="git-empty muted">
          {gh.state === "not-installed"
            ? "Pull requests use the GitHub CLI. Install it with brew install gh, then run gh auth login."
            : gh.state === "signed-out"
              ? "Sign the GitHub CLI in: run gh auth login in a terminal."
              : "This repository isn't on GitHub."}
        </div>
      )}
      {gh?.state === "ready" && (
        <>
          {g.currentPr ? (
            <PrRow pr={g.currentPr} current />
          ) : (
            s.branch &&
            s.branch !== gh.defaultBranch && (
              <button className="git-pr-create" disabled={!!g.busy} onClick={createPullRequest}>
                <Icon d={ICONS.plus} size={13} /> Create pull request for {s.branch}
              </button>
            )
          )}
          {others.map((pr) => (
            <PrRow key={pr.number} pr={pr} current={false} />
          ))}
          {!g.prs.length && !g.currentPr && <div className="git-empty muted">No open pull requests in {gh.repo}.</div>}
        </>
      )}
    </Section>
  );
}
