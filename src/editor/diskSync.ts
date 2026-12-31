// Keeping open files in step with the disk. Rust's watcher.rs sends
// `fs-changed` with the paths that changed (debounced); here that becomes:
//
//   - the explorer re-reads the folders involved (onFsChange)
//   - git colours and the branch refresh
//   - ⌘P's file list is re-read next time
//   - an open file that changed reloads in place if it has no unsaved edits,
//     or shows "This file changed on disk" if it does
//   - an open file that was deleted gets a struck-through tab
//
// Perihelion's own saves come back as events too. They're recognised by content:
// `diskText` is what Perihelion last read from or wrote to each path, and a change
// event whose content matches it is not news.

import { editorText } from "../backupText";
import { recordVersions } from "../history";
import { listen } from "@tauri-apps/api/event";
import { Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import * as api from "../api";
import { isRemote } from "../remote";
import { getState, toast } from "../store";
import { editors, fromDisk, viewForPath } from "./registry";
import { forgetEditorConfigs, settleIndent } from "./fileIndent";
import { minimalChange } from "./groups";
import { isUntitled } from "./untitled";
import { invalidateFileCache } from "../ui/Palette";
import { refreshGit, setPathTabs } from "../workspace";

const diskText = new Map<string, string>();

/** What the file at `path` holds on disk, as far as Perihelion knows (it just read or wrote it). */
export function rememberDiskText(path: string, text: string) {
  diskText.set(path, text);
}

/** Forgets it, as if the file had never been read. */
export const forgetDiskText = (path: string) => void diskText.delete(path);

/** The text Perihelion last read from or wrote to `path`, if it has. */
export const diskTextOf = (path: string) => diskText.get(path);

const fsListeners = new Set<(paths: string[]) => void>();
/** Called with the changed paths (files and folders) after each burst of changes. */
export function onFsChange(f: (paths: string[]) => void): () => void {
  fsListeners.add(f);
  return () => fsListeners.delete(f);
}

let listening = false;
let watchedRoot: string | null = null;

/** Starts watching the workspace (replacing the previous folder's watcher). */
export async function watchWorkspace(root: string) {
  if (!listening) {
    listening = true;
    // The watcher only sees the open folder, so look at the other files on coming back.
    window.addEventListener("focus", () => {
      const inside = `${getState().root}/`;
      for (const p of new Set(getState().tabs.flatMap((t) => (t.kind === "file" ? [t.path] : []))))
        if (!p.startsWith(inside) && !isUntitled(p) && !isRemote(p) && diskText.has(p)) void checkFile(p);
    });
    await listen<{ root: string; paths: string[] }>("fs-changed", (e) => {
      if (e.payload.root === getState().root) handleChanges(e.payload.root, e.payload.paths);
    });
  }
  diskText.clear();
  forgetEditorConfigs();
  watchedRoot = root;
  try {
    await api.watchStart(root);
  } catch (e) {
    console.warn(`Not watching ${root}: ${e}`);
  }
}

/** Every open file works out its indentation again: an .editorconfig or the setting changed. */
export function editorConfigChanged() {
  forgetEditorConfigs();
  for (const t of getState().tabs) {
    const view = editors.get(t.id);
    if (view && t.kind === "file") void settleIndent(view, t.path, () => editors.get(t.id) === view);
  }
}

let gitTimer: ReturnType<typeof setTimeout> | undefined;

export function handleChanges(root: string, paths: string[]) {
  if (root !== watchedRoot) return;
  // A checkout or commit touches .git/HEAD or .git/index: only git state changed.
  clearTimeout(gitTimer);
  gitTimer = setTimeout(refreshGit, 200);
  const files = paths.filter((p) => !p.startsWith(`${root}/.git/`));
  if (!files.length) return;
  invalidateFileCache();
  if (files.some((p) => p.endsWith("/.editorconfig"))) editorConfigChanged();
  for (const f of fsListeners) f(files);
  const changed = new Set(files);
  const open = new Set(getState().tabs.flatMap((t) => (t.kind === "file" ? [t.path] : [])));
  for (const path of open) {
    // The file itself, or a folder it's in (`rm -r dir` may only report the folder).
    if (changed.has(path) || files.some((d) => path.startsWith(d + "/"))) void checkFile(path);
  }
}

const turns = new Map<string, Promise<unknown>>();
/** One thing at a time per file: a save, or a look at what's on disk (half-way through a save it would seem changed). */
export function inTurn<T>(path: string, run: () => Promise<T>): Promise<T> {
  const before = turns.get(path) ?? Promise.resolve();
  const mine = before.then(run, run);
  turns.set(path, mine);
  const done = () => void (turns.get(path) === mine && turns.delete(path));
  mine.then(done, done);
  return mine;
}

/** Compares an open file with the disk and reloads, flags or strikes its tab. */
export const checkFile = (path: string) => inTurn(path, () => lookAtDisk(path));

/** The same, for a caller that has its turn already. */
export async function lookAtDisk(path: string) {
  let file: api.OpenedFile;
  try {
    file = await api.readFile(path);
  } catch (e) {
    if (/no such file|not found|cannot find the (file|path)/i.test(String(e))) {
      setPathTabs(path, { deleted: true });
      void recordVersions([{ path, source: "outside" }]); // the deletion, so the last version can be brought back
    }
    return;
  }
  setPathTabs(path, { deleted: false, encoding: file.encoding ?? undefined });
  if (file.readOnly) return; // too big or binary: nothing loaded to compare
  if (file.text === diskText.get(path)) return; // our own save, or nothing new
  const view = viewForPath(path);
  if (!view) return;
  // Local History: changed from outside (Claude, git, another editor).
  const before = diskText.get(path);
  void recordVersions([{ path, text: file.text, ...(before !== undefined ? { before } : {}), source: "outside" }]);
  diskText.set(path, file.text);
  const tabs = getState().tabs.filter((t) => t.kind === "file" && t.path === path);
  if (editorText(file.text) === view.state.doc.toString()) return setPathTabs(path, { dirty: false, changedOnDisk: false });
  if (tabs.some((t) => t.kind === "file" && t.dirty)) setPathTabs(path, { changedOnDisk: true });
  else replaceWithDisk(view, path, file.text);
}

/**
 * Swaps the editor's text for `text` as one small edit (only the span that
 * differs), so the cursor, selection and scroll position outside it stay put.
 * It's an ordinary undoable step: ⌘Z brings your version back.
 */
function replaceWithDisk(view: EditorView, path: string, text: string) {
  const change = minimalChange(view.state.doc.toString(), editorText(text));
  if (change) view.dispatch({ changes: change, annotations: [fromDisk.of(true), Transaction.userEvent.of("reload")] });
  setPathTabs(path, { dirty: false, changedOnDisk: false });
}

/** "Reload (discard my edits)" on the changed-on-disk bar. */
export async function reloadFromDisk(path: string) {
  if (isUntitled(path)) return;
  try {
    const file = await api.readFile(path);
    diskText.set(path, file.text);
    const view = viewForPath(path);
    if (view) replaceWithDisk(view, path, file.text);
  } catch (e) {
    toast(`Couldn't reload: ${e}`, "error");
  }
}

/** "Keep mine": hide the bar; the next save overwrites the disk version. */
export function keepMine(path: string) {
  setPathTabs(path, { changedOnDisk: false });
}
