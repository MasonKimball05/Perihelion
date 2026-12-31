// Applies a language server's WorkspaceEdit to the workspace (rename, and
// any future code action). The pure part, turning edits into changes, is in
// edits.ts; this file does the I/O:
//
//   file open in an editor → one CodeMirror transaction on its view, so ⌘Z
//                            undoes it there and the tab shows as unsaved
//   file not open          → read it, apply the edits back to front, write it
//                            (through Rust, which saves atomically)
//   create/rename/delete   → Rust's create_path / rename_path / trash_path
//
// Every step records how to reverse itself, so the whole edit (several files
// at once) can be undone from the summary toast, or with ⌘Z in any of the
// editors it changed (workspaceUndo below), as long as nothing has been
// typed there since.

import { ChangeSet, Prec, type Extension, type Text } from "@codemirror/state";
import { isolateHistory, undo as undoInView } from "@codemirror/commands";
import { keymap, type EditorView } from "@codemirror/view";
import * as api from "../api";
import { relativePath } from "../api";
import { getState, toast } from "../store";
import { viewForPath } from "../editor/registry";
import { followMove } from "../editor/follow";
import { bumpFs, closeTab } from "../workspace";
import { lspManager } from "./manager";
import { pathToUri, uriToPath } from "./positions";
import { applyTextEdits, resolveEdits, summarizeOps, workspaceEditOps, type TextEdit, type WorkspaceEdit } from "./edits";

/** Applies TextEdits to an open editor as one undoable transaction. Returns false if there was nothing to do. */
export function applyEditsToView(view: EditorView, edits: TextEdit[], userEvent = "lsp.edit"): boolean {
  const changes = resolveEdits(view.state.doc.toString(), edits);
  if (!changes.length) return false;
  view.dispatch({ changes, userEvent, scrollIntoView: false });
  return true;
}

/**
 * The last edit that changed more than one file, for ⌘Z: which open
 * documents it left in which state (⌘Z only applies while they're unchanged).
 */
let lastMulti: { after: Map<string, Text>; label: string; undo: () => Promise<string[]> } | null = null;

/** Undoes the last multi-file edit everywhere. */
async function undoLastMulti() {
  const m = lastMulti;
  lastMulti = null;
  if (!m) return;
  const problems = await m.undo();
  toast(problems.length ? `Undone, except: ${problems.join("; ")}` : `Undid ${m.label}`, problems.length ? "error" : "info");
}

/**
 * ⌘Z in an editor the last multi-file edit changed, before anything else
 * changed it: undo that edit in every file, not just this one.
 */
export function workspaceUndo(path: string): Extension {
  return Prec.highest(
    keymap.of([
      {
        key: "Mod-z",
        run: (view) => {
          const after = lastMulti?.after.get(path);
          if (!after || !view.state.doc.eq(after)) return false;
          void undoLastMulti();
          return true;
        },
      },
    ]),
  );
}

export interface AppliedEdit {
  /** Text edits made and files touched: "Renamed in 7 places across 3 files". */
  edits: number;
  files: number;
  /** Set when a step failed; the steps before it stay applied (undo reverts them). */
  error: string | null;
  /** Reverts every applied step, newest first. Resolves with what couldn't be reverted. */
  undo: () => Promise<string[]>;
}

type FileEvent = { uri: string; type: 1 | 2 | 3 }; // created, changed, deleted
const fileTab = (path: string) => getState().tabs.find((t) => t.kind === "file" && t.path === path);
const rel = (path: string) => relativePath(getState().root, path);

/**
 * Applies a WorkspaceEdit. Throws (changing nothing) if the edit is stale:
 * it targets a version of an open file that has changed since, or would
 * rename or delete a file with unsaved changes.
 */
export async function applyWorkspaceEdit(edit: WorkspaceEdit | null, { undoKey = true } = {}): Promise<AppliedEdit> {
  const ops = workspaceEditOps(edit);
  const { edits, files } = summarizeOps(ops);

  // Check everything before touching anything.
  for (const op of ops) {
    if (op.kind === "edit") {
      const path = uriToPath(op.uri);
      if (op.version === null || !viewForPath(path)) continue;
      await lspManager.flush(path); // typing since the request bumps the version
      const v = lspManager.versionOf(path);
      if (v !== null && v !== op.version) throw new Error(`${rel(path)} changed while the language server was working. Try again.`);
    } else {
      const path = uriToPath(op.kind === "rename" ? op.oldUri : op.uri);
      const tab = fileTab(path);
      if (tab?.kind === "file" && tab.dirty) throw new Error(`Save ${tab.title} first: this edit would ${op.kind} it.`);
    }
  }

  const undos: (() => Promise<void>)[] = [];
  const events: FileEvent[] = [];
  let error: string | null = null;
  for (const op of ops) {
    try {
      if (op.kind === "edit") await editFile(uriToPath(op.uri), op.edits, undos, events);
      else if (op.kind === "create") await createFile(uriToPath(op.uri), op.options ?? {}, undos, events);
      else if (op.kind === "rename") await renameFile(uriToPath(op.oldUri), uriToPath(op.newUri), op.options ?? {}, undos, events);
      else await deleteFile(uriToPath(op.uri), op.options ?? {}, undos, events);
    } catch (e) {
      error = String(e);
      break; // failureHandling "abort", as CLIENT_CAPABILITIES promises
    }
  }
  await settle(events);

  const undoAll = async () => {
      const problems: string[] = [];
      for (const u of undos.reverse()) {
        try {
          await u();
        } catch (e) {
          problems.push(String(e));
        }
      }
      undos.length = 0; // a second click does nothing
      if (lastMulti?.undo === undoAll) lastMulti = null;
      await settle(events.map((e) => ({ ...e })));
      return problems;
  };
  // Remember it for ⌘Z when it spans files. (Not when it's half of something ⌘Z wouldn't undo: `undoKey`.)
  if (undoKey && files > 1 && undos.length) {
    const after = new Map<string, Text>();
    for (const op of ops) {
      if (op.kind !== "edit") continue;
      const path = uriToPath(op.uri);
      const v = viewForPath(path);
      if (v) after.set(path, v.state.doc);
    }
    lastMulti = { after, label: `the edit in ${files} files`, undo: undoAll };
  }
  return { edits, files, error, undo: undoAll };
}

/** Tells the servers and the explorer/git about files changed on disk. */
async function settle(events: FileEvent[]) {
  if (!events.length) return;
  await lspManager.notifyAll("workspace/didChangeWatchedFiles", { changes: events });
  bumpFs();
}

async function editFile(path: string, edits: TextEdit[], undos: (() => Promise<void>)[], events: FileEvent[]) {
  const view = viewForPath(path);
  if (view) {
    const before = view.state.doc;
    const changes = ChangeSet.of(resolveEdits(before.toString(), edits), before.length);
    if (changes.empty) return;
    // Its own history entry, so undoing it never takes your typing with it.
    view.dispatch({ changes, userEvent: "lsp.edit", scrollIntoView: false, annotations: isolateHistory.of("full") });
    const after = view.state.doc;
    const inverse = changes.invert(before);
    undos.push(async () => {
      const v = viewForPath(path);
      if (!v || !v.state.doc.eq(after)) throw new Error(`${rel(path)} was edited since, so it was left as is`);
      // The editor's own undo when it can (so ⌘⇧Z redoes it there); a
      // reopened editor has no history of it, so apply the inverse instead.
      if (!undoInView(v) || !v.state.doc.eq(before)) {
        if (v.state.doc.eq(after)) v.dispatch({ changes: inverse, userEvent: "lsp.edit" });
      }
    });
    return;
  }
  const file = await api.readFile(path);
  if (file.readOnly) throw new Error(`${rel(path)}: ${file.note ?? "can't be edited"}`);
  const next = applyTextEdits(file.text, edits);
  if (next === file.text) return;
  await api.writeFile(path, next);
  events.push({ uri: pathToUri(path), type: 2 });
  undos.push(async () => {
    if (viewForPath(path)) throw new Error(`${rel(path)} is open now, so it was left as is`);
    if ((await api.readFile(path)).text !== next) throw new Error(`${rel(path)} changed since, so it was left as is`);
    await api.writeFile(path, file.text);
  });
}

const exists = (e: unknown) => /already exists/.test(String(e));

async function createFile(path: string, o: { overwrite?: boolean; ignoreIfExists?: boolean }, undos: (() => Promise<void>)[], events: FileEvent[]) {
  try {
    await api.createPath(path, false);
  } catch (e) {
    if (!exists(e)) throw e;
    if (!o.overwrite) {
      if (o.ignoreIfExists) return;
      throw new Error(`${rel(path)} already exists`);
    }
    const old = (await api.readFile(path)).text;
    await api.writeFile(path, "");
    events.push({ uri: pathToUri(path), type: 2 });
    undos.push(() => api.writeFile(path, old));
    return;
  }
  events.push({ uri: pathToUri(path), type: 1 });
  undos.push(() => api.trashPath(path));
}

async function renameFile(
  from: string,
  to: string,
  o: { overwrite?: boolean; ignoreIfExists?: boolean },
  undos: (() => Promise<void>)[],
  events: FileEvent[],
) {
  try {
    await api.renamePath(from, to);
  } catch (e) {
    if (!exists(e)) throw e;
    if (!o.overwrite) {
      if (o.ignoreIfExists) return;
      throw new Error(`${rel(to)} already exists`);
    }
    await api.trashPath(to); // recoverable from the Trash
    await api.renamePath(from, to);
  }
  events.push({ uri: pathToUri(from), type: 3 }, { uri: pathToUri(to), type: 1 });
  // Open tabs follow the file to its new name.
  await followMove(from, to);
  undos.push(async () => {
    const moved = fileTab(to);
    if (moved?.kind === "file" && moved.dirty) throw new Error(`${rel(to)} has unsaved changes, so it wasn't renamed back`);
    await api.renamePath(to, from);
    await followMove(to, from);
  });
}

async function deleteFile(path: string, o: { ignoreIfNotExists?: boolean }, undos: (() => Promise<void>)[], events: FileEvent[]) {
  // Keep a file's text so undo can put it back (folders go to the Trash only).
  const saved = await api.readFile(path).catch(() => null);
  const tab = fileTab(path);
  if (tab) await closeTab(tab.id);
  try {
    await api.trashPath(path);
  } catch (e) {
    if (o.ignoreIfNotExists && /not found|No such file|does not exist/i.test(String(e))) return;
    throw e;
  }
  events.push({ uri: pathToUri(path), type: 3 });
  undos.push(async () => {
    if (!saved || saved.readOnly) throw new Error(`${rel(path)} is in the Trash; restore it from there`);
    await api.createPath(path, false);
    await api.writeFile(path, saved.text);
  });
}
