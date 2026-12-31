// Open tabs follow a file that moves: renamed, dragged to another folder, or
// saved under another name. An editor is built around its path (its language,
// its server, its git marks), so each tab is swapped for a new one that starts
// with the old one's text, cursor and undo history.

import { historyField } from "@codemirror/commands";
import { EditorState, type EditorStateConfig } from "@codemirror/state";
import { basename, renamePath } from "../api";
import { repathBookmarks } from "../bookmarks";
import { repathBreakpoints } from "../debug/breakpoints";
import { getState, update, type Tab } from "../store";
import { repathRecent } from "../recentFiles";
import { bumpFs, newTabId, repathClosed } from "../workspace";
import { invalidateFileCache } from "../ui/Palette";
import { keepPosition } from "../session";
import { diskTextOf, rememberDiskText } from "./diskSync";
import { replaceTab } from "./groups";
import { movedPath } from "./movedPath";
import { movePlaces } from "./navigation";
import { editors } from "./registry";

type FileTab = Extract<Tab, { kind: "file" }>;

const carried = new Map<string, unknown>();

/** The state a swapped tab starts with, if it has one. For FileEditor, once. */
export function takeCarried(tabId: string, config: EditorStateConfig): EditorState | null {
  const json = carried.get(tabId);
  if (!json) return null;
  carried.delete(tabId);
  return EditorState.fromJSON(json, config, { history: historyField });
}

/** Swaps each of these tabs for one showing `path`. Resolves once their editors are there. */
export async function swapTabs(swaps: { id: string; path: string; patch?: Partial<FileTab> }[]) {
  const waiting: string[] = [];
  const next = new Map<string, FileTab>();
  for (const { id, path, patch } of swaps) {
    const t = getState().tabs.find((x) => x.id === id);
    if (t?.kind !== "file") continue;
    const view = editors.get(id);
    const tab: FileTab = { ...t, id: newTabId(), path, title: basename(path), deleted: false, ...patch };
    if (view && !t.readOnly) {
      carried.set(tab.id, view.state.toJSON({ history: historyField }));
      keepPosition(id, tab.id);
      waiting.push(tab.id);
    } else Object.assign(tab, { readOnly: false, note: undefined }); // it's read again
    next.set(id, tab);
  }
  if (!next.size) return;
  update((s) => ({
    tabs: s.tabs.map((t) => next.get(t.id) ?? t),
    groups: [...next].reduce((groups, [old, tab]) => replaceTab(groups, old, tab.id), s.groups),
    ...(s.active && next.has(s.active) ? { active: next.get(s.active)!.id } : {}),
  }));
  for (const end = Date.now() + 1000; Date.now() < end && waiting.some((id) => !editors.has(id)); ) await new Promise((r) => setTimeout(r, 10));
}

/** Renames or moves a file or folder, and everything open in it. */
export async function moveFile(from: string, to: string) {
  await renamePath(from, to);
  await followMove(from, to);
  invalidateFileCache();
  bumpFs();
}

/** Call after `from` (a file or a folder) has become `to` on disk. */
export async function followMove(from: string, to: string) {
  const tabs = getState().tabs.filter((t): t is FileTab => t.kind === "file" && movedPath(t.path, from, to) !== t.path);
  for (const t of tabs) {
    const disk = diskTextOf(t.path);
    if (disk !== undefined) rememberDiskText(movedPath(t.path, from, to), disk);
  }
  repathBreakpoints((p) => movedPath(p, from, to));
  repathBookmarks((p) => movedPath(p, from, to));
  movePlaces((p) => movedPath(p, from, to));
  repathRecent((p) => movedPath(p, from, to));
  repathClosed((p) => movedPath(p, from, to));
  update((s) => ({ diagnostics: Object.fromEntries(Object.entries(s.diagnostics).filter(([p]) => movedPath(p, from, to) === p)) }));
  await swapTabs(tabs.map((t) => ({ id: t.id, path: movedPath(t.path, from, to) })));
}
