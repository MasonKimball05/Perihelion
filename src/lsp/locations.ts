// Find All References (⇧F12), Go to Implementation (⌘F12) and Go to Type
// Definition. All three answer with a list of locations; one result opens
// directly, several fill the References panel (src/modules/refactor).
//
// The panel's state lives here, outside the app store, with its own tiny
// subscribe/snapshot pair for useSyncExternalStore: nothing else needs it.

import { useSyncExternalStore } from "react";
import type { EditorView } from "@codemirror/view";
import * as api from "../api";
import { toast, update } from "../store";
import { viewForPath } from "../editor/registry";
import { openFile } from "../workspace";
import { lspManager } from "./manager";
import { toLsp, uriToPath } from "./positions";
import { groupLocations, lineStarts, lineText, normalizeLocations, plural, type Location, type LocationLink } from "./edits";

export interface RefItem {
  line: number; // 1-based
  col: number; // 1-based
  /** The match within `text` (UTF-16 offsets), for highlighting; to === from when it spans lines. */
  from: number;
  to: number;
  text: string;
}
export interface RefResults {
  title: string;
  files: { path: string; items: RefItem[] }[];
  total: number;
  at: number;
}

let results: RefResults | null = null;
const listeners = new Set<() => void>();
export function useReferences() {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => results,
  );
}

/** Reads the matching lines: from the editor if the file is open, else from disk. */
export async function toResults(title: string, locs: Location[]): Promise<RefResults> {
  const files = await Promise.all(
    groupLocations(locs).map(async ({ uri, ranges }) => {
      const path = uriToPath(uri);
      const text = viewForPath(path)?.state.doc.toString() ?? (await api.readFile(path).then((f) => f.text).catch(() => ""));
      const starts = lineStarts(text);
      const items = ranges.map((r) => {
        const line = lineText(text, starts, r.start.line);
        const from = Math.min(r.start.character, line.length);
        const to = r.end.line === r.start.line ? Math.min(r.end.character, line.length) : from;
        return { line: r.start.line + 1, col: r.start.character + 1, from, to, text: line };
      });
      return { path, items };
    }),
  );
  return { title, files, total: locs.length, at: Date.now() };
}

export function showResults(r: RefResults) {
  results = r;
  listeners.forEach((l) => l());
  update({ panel: "references", panelVisible: true });
}

export function clearResults() {
  results = null;
  listeners.forEach((l) => l());
}

export function openItem(path: string, item: RefItem) {
  openFile(path, { line: item.line, col: item.col, length: Math.max(0, item.to - item.from) });
}

/** The identifier under the cursor, for panel titles ("References to greet"). */
export function symbolAt(view: EditorView, pos: number) {
  const w = view.state.wordAt(pos);
  return w ? view.state.sliceDoc(w.from, w.to) : "symbol";
}

export async function findReferences(view: EditorView, path: string, pos = view.state.selection.main.head) {
  const name = symbolAt(view, pos);
  let answers: Location[][];
  try {
    await lspManager.flushAll();
    answers = await lspManager.requestAll<Location[]>(path, "textDocument/references", "referencesProvider", {
      position: toLsp(view.state.doc, pos),
      context: { includeDeclaration: true },
    });
  } catch (e) {
    return toast(String(e), "error");
  }
  const locs = answers.flat();
  if (!locs.length) return toast(`No references to ${name} found`);
  const r = await toResults(`${plural(locs.length, "reference")} to ${name}`, locs);
  r.title = `${r.title} in ${plural(r.files.length, "file")}`;
  showResults(r);
}

const KINDS = {
  implementation: { method: "textDocument/implementation", capability: "implementationProvider", noun: "implementation" },
  typeDefinition: { method: "textDocument/typeDefinition", capability: "typeDefinitionProvider", noun: "type definition" },
} as const;

/** Go to Implementation / Type Definition: jump if there's one answer, list them if several. */
export async function goToLocations(view: EditorView, path: string, kind: keyof typeof KINDS, pos = view.state.selection.main.head) {
  const k = KINDS[kind];
  const name = symbolAt(view, pos);
  if (!(await lspManager.handles(path, k.capability)).length) return toast(`No language server for this file supports Go to ${k.noun}.`);
  let res: Location | Location[] | LocationLink[] | null;
  try {
    res = await lspManager.requestFirst(path, k.method, k.capability, { position: toLsp(view.state.doc, pos) });
  } catch (e) {
    return toast(String(e), "error");
  }
  const locs = normalizeLocations(res);
  if (!locs.length) return toast(`No ${k.noun} found for ${name}`);
  if (locs.length === 1) {
    const { uri, range } = locs[0];
    return openFile(uriToPath(uri), { line: range.start.line + 1, col: range.start.character + 1 });
  }
  showResults(await toResults(`${plural(locs.length, k.noun)} of ${name}`, locs));
}
