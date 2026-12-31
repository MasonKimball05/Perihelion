// Live CodeMirror views, one per open file tab, keyed by tab id.
// Each tab keeps its own EditorView (hidden when inactive) so undo history,
// scroll position, selections and folds survive switching tabs.
//
// The same file can be open in two editor groups: two tabs, two views. They
// stay one document because every edit made in one view is replayed into the
// others (see syncToOtherViews), so there's never a second version to merge.

import { Annotation, EditorSelection, Transaction } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { getState } from "../store";

export const editors = new Map<string, EditorView>();

/** Marks a transaction replayed from another view of the same file (don't replay it back). */
export const fromOtherView = Annotation.define<boolean>();
/** Marks a transaction that loaded the file's text from disk (it doesn't make the tab dirty). */
export const fromDisk = Annotation.define<boolean>();
/** Marks the unsaved edits put back when a file opens. Bookmarks and breakpoints were saved with them, so they're where they belong. */
export const fromBackup = Annotation.define<boolean>();

/** Every live view showing `path` (one per editor group it's open in). */
export function viewsForPath(path: string): EditorView[] {
  const out: EditorView[] = [];
  for (const t of getState().tabs) {
    const v = t.kind === "file" && t.path === path ? editors.get(t.id) : undefined;
    if (v) out.push(v);
  }
  return out;
}

export function viewForPath(path: string): EditorView | undefined {
  return viewsForPath(path)[0];
}

/**
 * Told a file's path after any change to its text in an editor: typing, undo,
 * a reload from disk. Fires once per view of the file, so batch the work.
 */
const docListeners = new Set<(path: string) => void>();
export function onDocChanged(f: (path: string) => void) {
  docListeners.add(f);
  return () => void docListeners.delete(f);
}
export function docChanged(path: string) {
  for (const f of docListeners) f(path);
}

/** Told a tab's id when the cursor moves in its editor, or the editor has just opened. */
const cursorListeners = new Set<(tabId: string) => void>();
export function onCursorMoved(f: (tabId: string) => void) {
  cursorListeners.add(f);
  return () => void cursorListeners.delete(f);
}
export function cursorMoved(tabId: string) {
  for (const f of cursorListeners) f(tabId);
}

export function activeEditor(): EditorView | undefined {
  const id = getState().active;
  return id ? editors.get(id) : undefined;
}

/** Replays this update's edits into the file's other views. Returns true if any came from disk. */
export function syncToOtherViews(u: ViewUpdate, path: string): boolean {
  let disk = false;
  for (const tr of u.transactions) {
    if (!tr.docChanged) continue;
    const loaded = tr.annotation(fromDisk) ?? false;
    disk ||= loaded;
    if (tr.annotation(fromOtherView)) continue;
    for (const other of viewsForPath(path)) {
      if (other === u.view) continue;
      const annotations = [fromOtherView.of(true), fromDisk.of(loaded), Transaction.addToHistory.of(false)];
      try {
        other.dispatch({ changes: tr.changes, annotations });
      } catch {
        // The documents drifted apart somehow: make the other one an exact copy.
        other.dispatch({ changes: { from: 0, to: other.state.doc.length, insert: u.state.doc.toString() }, annotations });
      }
    }
  }
  return disk;
}

/**
 * The active editor, waiting up to `ms` for it: a file tab mounts its editor
 * only after the file is read, so a command run right after openFile (e.g.
 * `perihelion file.py --command=…`) would otherwise find nothing.
 * Don't await it inside a command's run(): startup commands run before the
 * first render, so the editor can't appear until the command returns.
 */
export async function activeEditorReady(ms = 5000): Promise<EditorView | undefined> {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 50))) {
    const v = activeEditor();
    if (v || Date.now() > end) return v;
  }
}

export function revealPosition(tabId: string, r: { line: number; col?: number; length?: number }) {
  const view = editors.get(tabId);
  if (!view) return;
  const doc = view.state.doc;
  const line = doc.line(Math.min(Math.max(1, r.line), doc.lines));
  const from = Math.min(line.from + Math.max(0, (r.col ?? 1) - 1), line.to);
  const to = Math.min(from + (r.length ?? 0), line.to);
  view.dispatch({
    selection: EditorSelection.single(from, to),
    effects: EditorView.scrollIntoView(from, { y: "center" }),
  });
  view.focus();
}
