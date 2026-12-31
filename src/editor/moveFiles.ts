// Renaming and moving files and folders: the imports that name them are updated
// first (by the language servers that can), then the files move and their open
// tabs with them. All of it happens or none of it, and one undo takes it back.

import * as api from "../api";
import { isRemote } from "../remote";
import { applyWorkspaceEdit, type AppliedEdit } from "../lsp/apply";
import { plural } from "../lsp/edits";
import { lspManager } from "../lsp/manager";
import { getState, toast } from "../store";
import { invalidateFileCache } from "../ui/Palette";
import { bumpFs } from "../workspace";
import { followMove } from "./follow";

export interface Move {
  from: string;
  to: string;
}

export interface Moved {
  /** ", and updated 3 imports in 2 files", or "". */
  also: string;
  /** Resolves with what couldn't be put back. */
  undo: () => Promise<string[]>;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Throws, with everything as it was, if one of them can't be moved. */
export async function moveFiles(moves: Move[]): Promise<Moved> {
  const all = await Promise.all(moves.map(async (m) => ({ ...m, isDir: !isRemote(m.from) && (await api.pathKind(m.from).catch(() => null)) === "folder" })));
  const edits = await updateImports(all);
  const done: Move[] = [];
  const putBack = async () => {
    const problems: string[] = [];
    for (const m of done.splice(0).reverse()) {
      try {
        await api.renamePath(m.to, m.from);
        await followMove(m.to, m.from);
      } catch (e) {
        problems.push(message(e));
      }
    }
    // Once they're back: an edit to a file that moved is undone where it was made.
    for (const e of edits.splice(0).reverse()) problems.push(...(await e.undo()));
    return problems;
  };
  try {
    for (const m of moves) {
      await api.renamePath(m.from, m.to);
      done.push(m);
      await followMove(m.from, m.to);
    }
  } catch (e) {
    const problems = await putBack();
    refresh();
    throw new Error([message(e), ...problems].join("; "));
  }
  await lspManager.afterMove(all);
  refresh();
  const places = edits.reduce((n, e) => n + e.edits, 0);
  return {
    also: places ? `, and updated ${plural(places, "import")} in ${plural(edits.reduce((n, e) => n + e.files, 0), "file")}` : "",
    undo: async () => {
      const problems = await putBack();
      await lspManager.afterMove(all.map((m) => ({ from: m.to, to: m.from, isDir: m.isDir })));
      refresh();
      return problems;
    },
  };
}

function refresh() {
  invalidateFileCache();
  bumpFs();
}

/** Never stops the move: at worst the imports are yours to change. */
async function updateImports(moves: (Move & { isDir: boolean })[]): Promise<AppliedEdit[]> {
  const { root, settings } = getState();
  const applied: AppliedEdit[] = [];
  if (!settings.updateImports || !root || isRemote(root)) return applied;
  try {
    for (const edit of await lspManager.beforeMove(moves)) {
      const a = await applyWorkspaceEdit(edit, { undoKey: false });
      applied.push(a);
      if (a.error) throw new Error(a.error);
    }
  } catch (e) {
    toast(`Some imports may still have the old name: ${message(e)}`, "error");
  }
  return applied;
}
