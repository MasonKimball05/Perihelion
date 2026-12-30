// Keeps a copy of unsaved edits in ~/.perihelion/unsaved, so a crash or a power cut
// doesn't lose them (src-tauri/src/backups.rs). A copy is written about a
// second after you type and goes once the file has nothing unsaved: you saved
// it, undid back to the disk's text, or closed it without saving. Copies that
// are still there when a folder opens are put back as unsaved edits.

import type { Text } from "@codemirror/state";
import { invoke } from "@tauri-apps/api/core";
import * as api from "./api";
import { BEHIND, fingerprint, judge } from "./backupText";
import { diskTextOf } from "./editor/diskSync";
import { onDocChanged, viewForPath } from "./editor/registry";
import { getState, subscribe, toast, update, type Tab } from "./store";
import { isUntitled } from "./editor/untitled";
import { newTabId } from "./workspace";

interface Backup {
  path: string;
  root: string;
  disk: string;
  text: string;
}

const WAIT_MS = 1000;

/** The newest text of files with edits not copied yet. Kept here, as an editor that crashed can't be asked. */
const waiting = new Map<string, Text>();
/** Files this window has a copy of. */
const kept = new Set<string>();
/** Copies to put back once their file's editor opens. */
const restoring = new Map<string, Backup>();
let timer: ReturnType<typeof setTimeout> | undefined;
let stopped = false;

const isDirty = (path: string) => getState().tabs.some((t) => t.kind === "file" && t.path === path && t.dirty);

/** The file changed on disk since these edits began, and you haven't said which to keep. */
const isBehind = (path: string) => getState().tabs.some((t) => t.kind === "file" && t.path === path && t.changedOnDisk);

/** Writes what's waiting now. */
export async function flushBackups() {
  clearTimeout(timer);
  timer = undefined;
  if (stopped) return;
  const now = [...waiting].filter(([path]) => isDirty(path));
  waiting.clear();
  await Promise.all(
    now.map(async ([path, text]) => {
      const backup: Backup = { path, root: getState().root ?? "", disk: isBehind(path) ? BEHIND : fingerprint(diskTextOf(path)), text: text.toString() };
      await invoke("backup_save", { backup }).catch((e) => console.warn(`Couldn't keep a copy of ${path}: ${e}`));
      if (!isDirty(path)) kept.add(path); // saved while that was being written
    }),
  );
  dropClean();
}

/** Removes the copies of files that have nothing unsaved any more. */
function dropClean() {
  const clean = [...kept].filter((p) => !isDirty(p));
  if (!clean.length) return;
  for (const p of clean) kept.delete(p);
  void invoke("backup_drop", { paths: clean }).catch(console.error);
}

/** You chose not to save: this window's copies go, and no more are made. */
export async function discardBackups() {
  stopped = true;
  clearTimeout(timer);
  waiting.clear();
  await invoke("backup_drop", { paths: [...kept] }).catch(console.error);
  kept.clear();
}

/** Call once at startup, before a folder opens. */
export function installBackups() {
  onDocChanged((path) => {
    const doc = viewForPath(path)?.state.doc;
    if (!doc || stopped || !isDirty(path)) return;
    kept.add(path);
    waiting.set(path, doc);
    timer ??= setTimeout(() => void flushBackups(), WAIT_MS);
  });
  let last = getState().tabs;
  subscribe(() => {
    if (getState().tabs === last) return;
    last = getState().tabs;
    dropClean();
  });
}

/** Finds copies left over in this folder ("" for none) and opens a tab for each file that has none. */
export async function restoreBackups(root: string) {
  const found = await invoke<Backup[]>("backup_list", { root }).catch((e) => (console.warn(`Couldn't look for unsaved edits: ${e}`), []));
  restoring.clear();
  const changed: Backup[] = [];
  const same: string[] = [];
  await Promise.all(
    found.map(async (b) => {
      const disk = isUntitled(b.path) ? null : await api.readFile(b.path).catch(() => null);
      if (disk && !disk.readOnly && judge(b, disk.text) === "same") same.push(b.path);
      else changed.push(b);
    }),
  );
  if (same.length) void invoke("backup_drop", { paths: same }).catch(console.error);
  if (!changed.length) return;
  for (const b of changed) restoring.set(b.path, b);
  update((s) => {
    const open = new Set(s.tabs.flatMap((t) => (t.kind === "file" ? [t.path] : [])));
    const more = changed.filter((b) => !open.has(b.path)).map((b): Tab => ({ id: newTabId(), kind: "file", path: b.path, title: api.basename(b.path), dirty: false, readOnly: false }));
    return more.length ? { tabs: [...s.tabs, ...more], active: s.active ?? more[0].id } : {};
  });
  toast(changed.length === 1 ? `Brought back your unsaved edits to ${api.basename(changed[0].path)}` : `Brought back your unsaved edits to ${changed.length} files`);
}

/** The edits to put on a file that's just been opened. `disk` is undefined if it's gone. */
export function takeBackup(path: string, disk: string | undefined): { text: string; conflict: boolean } | null {
  const b = restoring.get(path);
  if (!b) return null;
  restoring.delete(path);
  const verdict = judge(b, disk);
  return verdict === "same" ? null : { text: b.text, conflict: verdict === "conflict" };
}
