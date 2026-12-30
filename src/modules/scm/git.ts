// Branches, remotes, stashes, merges/rebases and pull requests: the state the
// Source Control panel shows beyond the changed files, and the actions on it.
// The git side is src-tauri/src/git_ops.rs; pull requests go through the
// GitHub CLI in src-tauri/src/gh.rs.

import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ask } from "@tauri-apps/plugin-dialog";
import { useSyncExternalStore } from "react";
import { toast } from "../../store";
import { refreshGit } from "../../workspace";
import { openDialog } from "../../ui/Dialog";
import { pick } from "../../ui/Palette";
import { getScm, refreshScm } from "./state";

export interface Branch {
  name: string;
  remote: boolean;
  current: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone: boolean;
  sha: string;
  subject: string;
  date: number;
}
export interface Stash {
  id: string;
  message: string;
  when: string;
}
export interface PullRequest {
  number: number;
  title: string;
  author: { login: string };
  headRefName: string;
  baseRefName: string;
  isDraft: boolean;
  state: string;
  url: string;
  reviewDecision: string;
  updatedAt: string;
  checks: "passing" | "failing" | "pending" | "none";
}
export interface GhState {
  state: "ready" | "not-installed" | "signed-out" | "no-github-remote";
  repo: string | null;
  defaultBranch: string | null;
  message: string | null;
}

interface GitState {
  branches: Branch[];
  stashes: Stash[];
  remotes: string[];
  gh: GhState | null;
  prs: PullRequest[];
  currentPr: PullRequest | null;
  /** A label while a long operation (push, pull…) runs, for spinners. */
  busy: string | null;
}

let state: GitState = { branches: [], stashes: [], remotes: [], gh: null, prs: [], currentPr: null, busy: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<GitState>) => {
  state = { ...state, ...patch };
  listeners.forEach((f) => f());
};
export const useGit = () => useSyncExternalStore((f) => (listeners.add(f), () => listeners.delete(f)), () => state);
export const getGit = () => state;

const top = () => getScm()?.top ?? null;

/** Branches, stashes and remotes: fast, local, re-read with every status refresh. */
export async function refreshGitInfo() {
  const t = top();
  if (!t) return set({ branches: [], stashes: [], remotes: [] });
  try {
    set(await invoke<Pick<GitState, "branches" | "stashes" | "remotes">>("git_info", { top: t }));
  } catch {
    /* status refresh shows git errors already */
  }
}

/** GitHub: slower (network), so only on demand and when the repo changes. */
let ghFor: string | null = null;
export async function refreshPullRequests(force = false) {
  const t = top();
  if (!t) return;
  if (force || ghFor !== t || !state.gh) {
    ghFor = t;
    set({ gh: await invoke<GhState>("gh_state", { top: t }).catch(() => null) });
  }
  if (state.gh?.state !== "ready") return set({ prs: [], currentPr: null });
  const [prs, currentPr] = await Promise.all([
    invoke<PullRequest[]>("gh_pr_list", { top: t }).catch(() => []),
    invoke<PullRequest | null>("gh_pr_current", { top: t }).catch(() => null),
  ]);
  set({ prs, currentPr });
}

/**
 * Runs a git action: shows it as busy, refreshes everything after, and turns
 * failures into a readable toast. Returns false if it failed.
 */
async function act(label: string, f: (top: string) => Promise<unknown>, done?: string): Promise<boolean> {
  const t = top();
  if (!t) {
    toast("This folder isn't a git repository.", "error");
    return false;
  }
  set({ busy: label });
  try {
    await f(t);
    if (done) toast(done);
    return true;
  } catch (e) {
    toast(`${label} failed: ${String(e).replace(/^Error: /, "")}`, "error");
    return false;
  } finally {
    set({ busy: null });
    await refreshScm();
    refreshGit();
    refreshGitInfo();
  }
}

// ---------------- remote ----------------

export const fetchAll = () => act("Fetch", (top) => invoke("git_fetch", { top }), "Fetched from all remotes");
export const pull = (rebase?: boolean) =>
  act(rebase ? "Pull (rebase)" : "Pull", (top) => invoke("git_pull", { top, rebase: rebase ?? null }), "Pulled");
export async function push(force = false) {
  if (force) {
    const ok = await ask(
      "Force push replaces the remote branch with yours. Perihelion uses --force-with-lease, so it refuses if someone else pushed since you last fetched.",
      { title: "Force push", kind: "warning", okLabel: "Force push" },
    );
    if (!ok) return false;
  }
  const s = getScm();
  return act(force ? "Force push" : "Push", (top) => invoke("git_push", { top, force }), `Pushed ${s?.branch ?? "branch"}`);
}

/** One button that does what's needed: pull if behind, then push if ahead. */
export async function sync() {
  const s = getScm();
  const me = state.branches.find((b) => b.current);
  if (!me?.upstream) return push();
  if (s && s.behind > 0 && !(await pull())) return;
  if ((getScm()?.ahead ?? 0) > 0) await push();
  else if (!s?.behind) toast("Already up to date with the remote. (Fetch to check for new commits.)");
}

// ---------------- branches ----------------

export async function createBranch(from?: string) {
  const r = await openDialog({
    title: "New branch",
    message: from ? `Starting from ${from}.` : `Starting from ${getScm()?.branch ?? "the current commit"}.`,
    submit: "Create branch",
    fields: [
      { id: "name", label: "Branch name", type: "text", placeholder: "feature/login-page" },
      { id: "switch", label: "Switch to it", type: "checkbox", value: true },
    ],
    validate: (v) => (/\s/.test(String(v.name)) ? "Branch names can't contain spaces (use - or /)." : String(v.name).trim() ? null : "Give the branch a name."),
  });
  if (!r) return;
  const name = String(r.name).trim();
  await act("Create branch", (top) => invoke("git_branch_create", { top, name, from: from ?? null, switch: !!r.switch }), r.switch ? `Switched to new branch ${name}` : `Created ${name}`);
}

export async function switchTo(b: Branch) {
  const ok = await act("Switch branch", (top) => invoke("git_branch_switch", { top, name: b.name, remote: b.remote }), `Switched to ${b.remote ? b.name.replace(/^[^/]+\//, "") : b.name}`);
  // The usual reason a switch fails: uncommitted changes would be overwritten.
  if (!ok && getScm() && (getScm()!.changes.length || getScm()!.staged.length)) {
    toast("Your uncommitted changes are in the way. Stash them, then switch.", "info", {
      label: "Stash and switch",
      run: async () => {
        if (await act("Stash", (top) => invoke("git_stash", { top, message: `Before switching to ${b.name}`, includeUntracked: true }))) await switchTo(b);
      },
    });
  }
}

export async function renameBranch(b: Branch) {
  const r = await openDialog({
    title: `Rename ${b.name}`,
    submit: "Rename",
    fields: [{ id: "name", label: "New name", type: "text", value: b.name }],
    validate: (v) => (String(v.name).trim() && !/\s/.test(String(v.name)) ? null : "Enter a name without spaces."),
  });
  if (r) await act("Rename branch", (top) => invoke("git_branch_rename", { top, from: b.name, to: String(r.name).trim() }), `Renamed to ${r.name}`);
}

export async function deleteBranch(b: Branch) {
  const ok = await ask(`Delete the branch ${b.name}? Its commits stay reachable from other branches if they were merged.`, {
    title: "Delete branch",
    kind: "warning",
    okLabel: "Delete",
  });
  if (!ok) return;
  const t = top();
  if (!t) return;
  try {
    await invoke("git_branch_delete", { top: t, name: b.name, force: false });
    toast(`Deleted ${b.name}`);
  } catch (e) {
    // Not merged anywhere: deleting would lose its commits. Ask again, clearly.
    if (String(e).includes("not fully merged")) {
      const force = await ask(`${b.name} has commits that aren't merged into any other branch. Deleting it loses them. Delete anyway?`, {
        title: "Branch not merged",
        kind: "warning",
        okLabel: "Delete anyway",
      });
      if (force) await act("Delete branch", (top) => invoke("git_branch_delete", { top, name: b.name, force: true }), `Deleted ${b.name}`);
    } else toast(`Delete failed: ${e}`, "error");
  }
  await refreshGitInfo();
}

export async function mergeInto(b: Branch) {
  const cur = getScm()?.branch ?? "the current branch";
  const ok = await ask(`Merge ${b.name} into ${cur}?`, { title: "Merge", okLabel: "Merge" });
  if (!ok) return;
  const merged = await act("Merge", (top) => invoke("git_merge", { top, name: b.name }), `Merged ${b.name} into ${cur}`);
  if (!merged && getScm()?.operation) toast("The merge stopped on conflicts. Resolve them in the files under Merge conflicts, then Continue.", "info");
}

export async function rebaseOnto(b: Branch) {
  const cur = getScm()?.branch ?? "the current branch";
  const ok = await ask(`Rebase ${cur} onto ${b.name}? Your commits will be replayed on top of ${b.name}, which rewrites them. Don't rebase commits other people have already pulled.`, {
    title: "Rebase",
    kind: "warning",
    okLabel: "Rebase",
  });
  if (!ok) return;
  const done = await act("Rebase", (top) => invoke("git_rebase", { top, onto: b.name }), `Rebased ${cur} onto ${b.name}`);
  if (!done && getScm()?.operation) toast("The rebase stopped on a conflict. Resolve it, stage the file, then Continue.", "info");
}

export const continueOp = () => act("Continue", (top) => invoke("git_operation", { top, action: "continue" }), "Continued");
export const skipOp = () => act("Skip", (top) => invoke("git_operation", { top, action: "skip" }), "Skipped that commit");
export async function abortOp() {
  const op = getScm()?.operation;
  const ok = await ask(`Abort the ${op?.kind ?? "operation"}? Everything goes back to how it was before it started.`, {
    title: "Abort",
    kind: "warning",
    okLabel: "Abort",
  });
  if (ok) await act("Abort", (top) => invoke("git_operation", { top, action: "abort" }), `Aborted the ${op?.kind ?? "operation"}`);
}

/** ⌘⇧P → "Switch Branch…" and the status-bar branch: a VS Code-style picker. */
export async function branchPicker() {
  await refreshGitInfo();
  const local = state.branches.filter((b) => !b.remote);
  const localNames = new Set(local.map((b) => b.name));
  // Remote branches you don't have locally yet: switching creates a tracking branch.
  const remoteOnly = state.branches.filter((b) => b.remote && !localNames.has(b.name.replace(/^[^/]+\//, "")));
  pick("Switch to a branch", [
    { label: "+ Create new branch…", run: () => createBranch() },
    ...local.map((b) => ({
      label: b.current ? `${b.name} (current)` : b.name,
      detail: b.subject,
      run: () => (b.current ? undefined : switchTo(b)),
    })),
    ...remoteOnly.map((b) => ({ label: b.name, detail: `remote: ${b.subject}`, run: () => switchTo(b) })),
  ]);
}

// ---------------- stashes ----------------

export async function stashChanges() {
  const r = await openDialog({
    title: "Stash changes",
    message: "Puts your uncommitted changes aside and gives you a clean working tree. Apply the stash later to bring them back.",
    submit: "Stash",
    fields: [
      { id: "message", label: "Message (optional)", type: "text", placeholder: "half-done login form" },
      { id: "untracked", label: "Include untracked files", type: "checkbox", value: true },
    ],
  });
  if (r) await act("Stash", (top) => invoke("git_stash", { top, message: String(r.message), includeUntracked: !!r.untracked }), "Stashed your changes");
}

export const applyStash = (s: Stash, pop: boolean) =>
  act(pop ? "Pop stash" : "Apply stash", (top) => invoke("git_stash_apply", { top, id: s.id, pop }), pop ? "Applied and removed the stash" : "Applied the stash");

export async function dropStash(s: Stash) {
  const ok = await ask(`Delete the stash "${s.message}"? Its changes are lost.`, { title: "Drop stash", kind: "warning", okLabel: "Drop" });
  if (ok) await act("Drop stash", (top) => invoke("git_stash_drop", { top, id: s.id }), "Dropped the stash");
}

export async function undoLastCommit() {
  const ok = await ask("Undo the last commit? Its changes stay staged, so you can edit and commit again. Don't do this to a commit you've already pushed.", {
    title: "Undo last commit",
    okLabel: "Undo commit",
  });
  if (ok) await act("Undo commit", (top) => invoke("git_undo_commit", { top }), "Undid the last commit; its changes are staged");
}

// ---------------- pull requests ----------------

export async function createPullRequest() {
  const s = getScm();
  if (!s?.branch) return toast("Switch to a branch first.");
  const gh = state.gh;
  if (gh?.state !== "ready") return toast(gh?.message ?? "Pull requests need the GitHub CLI: brew install gh, then gh auth login.", "error");
  const base = gh.defaultBranch ?? "main";
  if (s.branch === base) return toast(`You're on ${base}. Create a branch for your change first.`, "info", { label: "New branch", run: () => createBranch() });
  // A sensible default title: the latest commit's subject.
  const latest = state.branches.find((b) => b.current)?.subject ?? s.branch;
  const bases = [...new Set([base, ...state.branches.filter((b) => !b.remote && !b.current).map((b) => b.name)])];
  const r = await openDialog({
    title: `Pull request from ${s.branch}`,
    message: s.changes.length || s.staged.length ? "You have uncommitted changes; they won't be part of the pull request until you commit them." : undefined,
    submit: "Create pull request",
    fields: [
      { id: "title", label: "Title", type: "text", value: latest },
      { id: "body", label: "Description", type: "textarea", placeholder: "What changed and why. Markdown works." },
      { id: "base", label: "Merge into", type: "select", value: base, options: bases.map((b) => ({ value: b, label: b })) },
      { id: "draft", label: "Create as a draft", type: "checkbox", value: false },
    ],
    validate: (v) => (String(v.title).trim() ? null : "Give the pull request a title."),
  });
  if (!r) return;
  let url = "";
  const ok = await act("Create pull request", async (top) => {
    url = await invoke<string>("gh_pr_create", { top, title: String(r.title), body: String(r.body), base: String(r.base), draft: !!r.draft });
  });
  if (ok) {
    toast(`Opened a pull request: ${url}`, "info", { label: "View on GitHub", run: () => openUrl(url) });
    refreshPullRequests();
  }
}

export async function checkoutPr(pr: PullRequest) {
  await act("Check out pull request", (top) => invoke("gh_pr_checkout", { top, number: pr.number }), `Checked out #${pr.number} (${pr.headRefName})`);
}

export async function mergePr(pr: PullRequest) {
  const r = await openDialog({
    title: `Merge #${pr.number}`,
    message: `${pr.title}\n${pr.headRefName} → ${pr.baseRefName}`,
    submit: "Merge on GitHub",
    fields: [
      {
        id: "method",
        label: "How",
        type: "select",
        value: "squash",
        options: [
          { value: "squash", label: "Squash and merge (one commit)" },
          { value: "merge", label: "Create a merge commit" },
          { value: "rebase", label: "Rebase and merge" },
        ],
      },
      { id: "delete", label: `Delete ${pr.headRefName} afterwards`, type: "checkbox", value: true },
    ],
  });
  if (!r) return;
  const ok = await act("Merge pull request", (top) => invoke("gh_pr_merge", { top, number: pr.number, method: String(r.method), deleteBranch: !!r.delete }), `Merged #${pr.number}`);
  if (ok) refreshPullRequests();
}
