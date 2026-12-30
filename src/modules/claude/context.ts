// Reads what the editor actions send to Claude: the file, the selected lines
// (or the line the cursor is on), and any problems reported on them.

import type { EditorView } from "@codemirror/view";
import { getState } from "../../store";
import { activeEditor, editors } from "../../editor/registry";
import { languageFor } from "../../editor/languages";
import type { CodeContext } from "./prompts";
import { pathOnDisk } from "../../editor/untitled";

/** The file tab a CodeMirror view belongs to. */
function pathOf(view: EditorView): string | null {
  for (const [id, v] of editors) {
    if (v !== view) continue;
    const tab = getState().tabs.find((t) => t.id === id);
    return pathOnDisk(tab);
  }
  return null;
}

export function codeContext(view: EditorView | undefined = activeEditor()): CodeContext | null {
  if (!view) return null;
  const path = pathOf(view);
  if (!path) return null;
  const { state } = view;
  const sel = state.selection.main;
  const doc = state.doc;
  let from: number;
  let to: number;
  if (sel.empty) {
    const line = doc.lineAt(sel.head);
    from = line.from;
    to = line.to;
  } else {
    from = sel.from;
    // A selection ending at the start of a line doesn't include that line.
    to = sel.to > sel.from && doc.lineAt(sel.to).from === sel.to ? sel.to - 1 : sel.to;
  }
  const fromLine = doc.lineAt(from).number;
  const toLine = doc.lineAt(Math.max(from, to)).number;
  const diagnostics = (getState().diagnostics[path] ?? []).filter((d) => d.line >= fromLine && d.line <= toLine);
  return {
    root: getState().root,
    path,
    fromLine,
    toLine,
    text: state.sliceDoc(from, Math.max(from, to)),
    language: languageFor(path).id,
    diagnostics,
  };
}
