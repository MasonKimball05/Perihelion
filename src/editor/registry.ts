// Live CodeMirror views, one per open file tab, keyed by tab id.
// Each tab keeps its own EditorView (hidden when inactive) so undo history,
// scroll position, selections and folds survive switching tabs.

import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { getState } from "../store";

export const editors = new Map<string, EditorView>();

export function viewForPath(path: string): EditorView | undefined {
  const tab = getState().tabs.find((t) => t.kind === "file" && t.path === path);
  return tab ? editors.get(tab.id) : undefined;
}

export function activeEditor(): EditorView | undefined {
  const id = getState().active;
  return id ? editors.get(id) : undefined;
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
