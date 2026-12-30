// Replace across files: asks Rust for the matches, then applies the ones you
// kept the way a rename is applied (src/lsp/apply.ts). A file open in an
// editor changes there, unsaved, so you can look before you save; the rest are
// written to disk, with the old text in Local History. One Undo takes it all back.

import { invoke } from "@tauri-apps/api/core";
import * as api from "../../api";
import { viewForPath } from "../../editor/registry";
import { recordVersions } from "../../history";
import { applyWorkspaceEdit } from "../../lsp/apply";
import { plural, type TextEdit } from "../../lsp/edits";
import { pathToUri } from "../../lsp/positions";
import { getState, toast } from "../../store";
import { editsFor, stillThere, type ReplaceFile, type ReplacePreview } from "./replacePlan";

const base = (root: string) => root.replace(/\/+$/, "");

export function previewReplace(root: string, query: string, regex: boolean, caseSensitive: boolean, replacement: string, only?: api.FileFilter): Promise<ReplacePreview> {
  const inside = base(root) + "/";
  const open = new Map<string, string>();
  for (const t of getState().tabs) {
    if (t.kind !== "file" || !t.dirty || !t.path.startsWith(inside)) continue;
    const view = viewForPath(t.path);
    if (view) open.set(t.path.slice(inside.length), view.state.doc.toString());
  }
  return invoke<ReplacePreview>("replace_preview", {
    root,
    query,
    regex,
    caseSensitive,
    with: replacement,
    files: only,
    open: [...open].map(([path, text]) => ({ path, text })),
  });
}

/** Makes these replacements. False, with nothing changed, if a file isn't as the preview saw it. */
export async function applyReplace(root: string, files: ReplaceFile[]): Promise<boolean> {
  const changes: Record<string, TextEdit[]> = {};
  const onDisk: { path: string; before: string }[] = [];
  const changed: string[] = [];
  for (const f of files) {
    const path = `${base(root)}/${f.path}`;
    const view = viewForPath(path);
    const text = view ? view.state.doc.toString() : await api.readFile(path).then((r) => (r.readOnly ? null : r.text), () => null);
    if (text === null || view?.state.readOnly || !stillThere(text, f.matches)) changed.push(f.path);
    else {
      changes[pathToUri(path)] = editsFor(f.matches);
      if (!view) onDisk.push({ path, before: text });
    }
  }
  if (changed.length) {
    toast(`Nothing was replaced: ${changed.slice(0, 3).join(", ")}${changed.length > 3 ? ` and ${changed.length - 3} more` : ""} changed since the search. Look over the new results and try again.`, "error");
    return false;
  }
  const applied = await applyWorkspaceEdit({ changes });
  void recordVersions(onDisk.map((f) => ({ ...f, source: "replace" })), root);
  const undo = {
    label: "Undo",
    run: async () => {
      const problems = await applied.undo();
      void recordVersions(onDisk.map((f) => ({ path: f.path, source: "replace" })), root);
      toast(problems.length ? `Undone, except: ${problems.join("; ")}` : "Put everything back", problems.length ? "error" : "info");
    },
  };
  if (applied.error) toast(`Replacing stopped partway: ${applied.error}`, "error", undo);
  else {
    const open = files.length - onDisk.length;
    toast(`Replaced ${plural(applied.edits, "place")} in ${plural(applied.files, "file")}${open ? ` (${open} open, not saved yet)` : ""}`, "info", undo);
  }
  return true;
}
