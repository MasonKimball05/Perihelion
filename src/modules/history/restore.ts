// Putting versions back: one file to a chosen version (the History tab), or a
// set of changes undone at once (a local-model message, "everything since…").
// Asks first, warns about files changed since, records what it did (so a
// restore can itself be undone), and reloads open editors.

import { ask } from "@tauri-apps/plugin-dialog";
import * as api from "../../api";
import { readVersion, recordVersions } from "../../history";
import { getState, toast } from "../../store";
import { reloadFromDisk } from "../../editor/diskSync";
import type { UndoStep } from "./plan";

const abs = (root: string, rel: string) => `${root.replace(/[\\/]+$/, "")}/${rel}`;

/** The file's text now, or null if it doesn't exist (or can't be read as text). */
async function current(path: string): Promise<string | null> {
  try {
    const f = await api.readFile(path);
    return f.note ? null : f.text;
  } catch {
    return null;
  }
}

async function put(path: string, hash: string, label: string): Promise<void> {
  if (hash) {
    const text = await readVersion(hash);
    await api.writeFile(path, text);
    await recordVersions([{ path, text, source: "restore", label }]);
  } else {
    // That version is "the file didn't exist".
    await api.trashPath(path);
    await recordVersions([{ path, source: "restore", label }]);
  }
  if (getState().tabs.some((t) => t.kind === "file" && t.path === path)) await reloadFromDisk(path);
}

/** One file back to one version (the History tab's Restore). */
export async function restoreVersion(rel: string, hash: string, when: string): Promise<boolean> {
  const root = getState().root;
  if (!root) return false;
  const path = abs(root, rel);
  const dirty = getState().tabs.some((t) => t.kind === "file" && t.path === path && t.dirty);
  const ok = await ask(
    `${hash ? `Put ${rel} back to how it was ${when}?` : `${rel} didn't exist ${when}. Move it to the Trash?`}${dirty ? "\n\nIt has unsaved changes in the editor; they'll be lost." : ""}\n\nThe version it has now stays in Local History, so this can be undone too.`,
    { title: "Restore", okLabel: hash ? "Restore" : "Move to Trash" },
  );
  if (!ok) return false;
  try {
    await put(path, hash, `Restored to ${when}`);
    toast(`${rel} is back to ${when}.`);
    return true;
  } catch (e) {
    toast(`Couldn't restore ${rel}: ${e}`, "error");
    return false;
  }
}

/** Undo a set of changes (a local-model message, or everything since a time), after asking. */
export async function applyUndo(steps: UndoStep[], what: string): Promise<boolean> {
  const root = getState().root;
  if (!root) return false;
  if (!steps.length) {
    toast("Nothing to undo there.");
    return false;
  }
  // Changed since? Compare with what those changes left.
  const changedSince: string[] = [];
  for (const s of steps) {
    const now = await current(abs(root, s.path));
    const left = s.left ? await readVersion(s.left).catch(() => null) : null;
    if (now !== left) changedSince.push(s.path);
  }
  const list = steps.map((s) => `• ${s.path}${s.restore ? "" : " (created by it: moved to the Trash)"}${changedSince.includes(s.path) ? " (changed since!)" : ""}`).join("\n");
  const ok = await ask(
    `Undo ${what}? These files go back to how they were before:\n\n${list}${
      changedSince.length ? `\n\n${changedSince.length === 1 ? "One was" : `${changedSince.length} were`} changed after that; those later changes will be undone too.` : ""
    }\n\nEverything stays in Local History, so this can be undone as well.`,
    { title: "Undo changes", kind: changedSince.length ? "warning" : "info", okLabel: "Undo them" },
  );
  if (!ok) return false;
  let done = 0;
  for (const s of steps) {
    try {
      await put(abs(root, s.path), s.restore, `Undid ${what}`);
      done++;
    } catch (e) {
      toast(`Couldn't restore ${s.path}: ${e}`, "error");
    }
  }
  toast(`Undid ${what}: ${done} file${done === 1 ? "" : "s"} put back.`);
  return done > 0;
}
