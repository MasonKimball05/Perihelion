// Opening a comparison: from commands, and the explorer's and tabs' menus.

import * as api from "../../api";
import { diskTextOf } from "../../editor/diskSync";
import { isImage } from "../../editor/imageFiles";
import { activeEditor } from "../../editor/registry";
import { isUntitled } from "../../editor/untitled";
import { recentFiles } from "../../recentFiles";
import { getState, toast } from "../../store";
import { pick } from "../../ui/Palette";
import { activeFilePath, openView } from "../../workspace";
import { hold, savedSide, tabTitle } from "./sides";

export const compare = (left: string, right: string) => openView("compare", tabTitle(left, right), { left, right });

/** The file chosen with "Select for Compare". */
let chosen: string | null = null;
export const selectForCompare = (path: string) => void (chosen = path);

/** The two menu items for a file, the second once another file is selected. */
export function compareItems(path: string): [string, () => void][] {
  if (isImage(path)) return [];
  const first = chosen;
  return [
    ["Select for Compare", () => selectForCompare(path)],
    ...(first && first !== path ? ([[`Compare with ${api.basename(first)}`, () => compare(first, path)]] as [string, () => void][]) : []),
  ];
}

function activeFile(): string | null {
  const path = activeFilePath();
  if (path && activeEditor()) return path;
  toast("Open a file first.");
  return null;
}

/** Another file, from a list of the folder's. */
export async function compareWithFile() {
  const path = activeFile();
  if (!path) return;
  const { root } = getState();
  const all = root ? (await api.listFiles(root)).map((f) => `${root}/${f}`) : [];
  const others = [...new Set([...recentFiles(), ...all])].filter((p) => p !== path && !isImage(p));
  if (!others.length) return toast("There's no other file here to compare with.");
  pick(
    `Compare ${api.basename(path)} with…`,
    others.map((p) => ({ label: api.relativePath(root, p), run: () => compare(path, p) })),
  );
}

/** The selection, or the whole file, with what you last copied. */
export async function compareWithClipboard() {
  const path = activeFile();
  const state = activeEditor()?.state;
  if (!path || !state) return;
  const { from, to, empty } = state.selection.main;
  const [a, b] = [state.doc.lineAt(from).number, state.doc.lineAt(to).number];
  const mine = empty ? path : hold({ name: `${api.basename(path)}, ${a === b ? `line ${a}` : `lines ${a}–${b}`}`, path, text: state.sliceDoc(from, to) });
  // The system may not let the clipboard be read without a paste: then the tab asks for one.
  const text = await navigator.clipboard.readText().catch(() => null);
  compare(hold({ name: "Clipboard", path, text: text || null }), mine);
}

export function compareWithSaved() {
  const path = activeFile();
  if (!path) return;
  if (isUntitled(path)) return toast("This file hasn't been saved yet.");
  const t = getState().tabs.find((x) => x.kind === "file" && x.path === path && x.dirty);
  if (!t && diskTextOf(path) !== undefined) return toast("There are no unsaved edits in this file.");
  compare(savedSide(path), path);
}
