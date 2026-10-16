// Source control state for the open workspace: the git status and the
// operations, wrapping the scm_* commands in src-tauri/src/scm.rs.
//
// Paths from Rust are relative to the repository root (`top`), which can be
// above the folder you opened.

import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import { getState } from "../../store";
import { isRemote } from "../../remote";
import { refreshGit } from "../../workspace";
import type { HunkAction, LineSelection } from "./hunks";

export interface Change {
  path: string;
  origPath: string | null;
  /** M, A, D, R, C, T, or U (untracked in `changes`, unmerged in `conflicts`). */
  status: string;
}

export interface ScmStatus {
  top: string;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  initial: boolean;
  staged: Change[];
  changes: Change[];
  conflicts: Change[];
  /** A merge / rebase / cherry-pick paused (usually on a conflict). */
  operation: {
    kind: string;
    head: string | null;
    onto: string | null;
    ontoName: string | null;
    branch: string | null;
    step: number | null;
    total: number | null;
  } | null;
}

/** `null` = not a repository; `undefined` = not loaded yet. */
let status: ScmStatus | null | undefined;
let error: string | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((f) => f());
const subscribe = (f: () => void) => (listeners.add(f), () => listeners.delete(f));

/** Runs `f` whenever the status is re-read. Returns an unsubscribe function. */
export const onScmChange = (f: () => void) => subscribe(f);
export const useScm = () => useSyncExternalStore(subscribe, () => status);
export const useScmError = () => useSyncExternalStore(subscribe, () => error);
export const getScm = () => status;

let run = 0;
export async function refreshScm() {
  const root = getState().root;
  const id = ++run;
  if (!root) {
    status = undefined;
    return notify();
  }
  if (isRemote(root)) {
    // git runs on folders here; for one on another machine use Homebase's buttons.
    status = null;
    error = null;
    return notify();
  }
  try {
    const s = await invoke<ScmStatus | null>("scm_status", { root });
    if (id !== run) return; // a newer refresh already answered
    status = s;
    error = null;
  } catch (e) {
    if (id !== run) return;
    error = String(e);
  }
  notify();
}

/** Runs a git write, then refreshes this panel and the explorer's colours. */
async function op<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const top = status?.top;
  if (!top) throw new Error("This folder isn't a git repository.");
  try {
    return await invoke<T>(cmd, { top, ...args });
  } finally {
    await refreshScm();
    refreshGit();
  }
}

export const stage = (paths: string[] = []) => op<void>("scm_stage", { paths });
export const unstage = (paths: string[] = []) => op<void>("scm_unstage", { paths, initial: status?.initial ?? false });
export const discard = (paths: string[]) => op<void>("scm_discard", { paths });
export const commit = (message: string, amend: boolean) => op<{ sha: string; summary: string }>("scm_commit", { message, amend });
export const lastMessage = () => invoke<string>("scm_last_message", { top: status?.top });
/** Stage / unstage / discard some lines of a file (src-tauri/src/hunks.rs). */
export const applyLines = (path: string, action: HunkAction, selection: LineSelection, expect: string | null) =>
  op<void>("scm_apply_lines", { path, action, selection, expect });
export const versions = (top: string, path: string, staged: boolean) =>
  invoke<{ original: string; modified: string; note: string | null }>("scm_versions", { top, path, staged });

export async function initRepo() {
  const root = getState().root;
  if (!root) return;
  await invoke("scm_init", { root });
  await refreshScm();
  refreshGit();
}

/** Number of changed files, for the activity-bar badge. */
export function changeCount(s: ScmStatus | null | undefined): number {
  if (!s) return 0;
  return new Set([...s.staged, ...s.changes, ...s.conflicts].map((c) => c.path)).size;
}
