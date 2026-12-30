// Local History, the recording side: every version of a file that Perihelion sees
// goes into ~/.perihelion/history/ (src-tauri/src/history.rs), so it can be looked
// at and restored later (the History module, src/modules/history/). Saves,
// the local model's edits (tagged with the message that made them) and
// changes from outside to open files are recorded; nothing here blocks, and a
// failure only costs that one version.

import { invoke } from "@tauri-apps/api/core";
import { getState } from "./store";
import { isRemote } from "./remote";
import { readFile } from "./api";

export interface HistoryEntry {
  /** Milliseconds. */
  t: number;
  /** Relative to the project. */
  path: string;
  /** "" when the file didn't exist. */
  hash: string;
  source: "save" | "local-ai" | "outside" | "restore" | "before" | string;
  label?: string;
  /** One local-model message's edits share a tag. */
  tag?: string;
  size: number;
}

export interface HistoryRecord {
  /** Absolute. */
  path: string;
  /** The new content; leave it out to read the disk (missing: a deletion). */
  text?: string;
  /** What was there just before, when known ("null": the file didn't exist). */
  before?: string | null;
  source: string;
  label?: string;
  tag?: string;
}

const listeners = new Set<() => void>();
/** Something was recorded (the History tab refreshes). */
export function onHistoryChange(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export async function recordVersions(records: HistoryRecord[], root = getState().root): Promise<void> {
  if (!root || !records.length) return;
  // Rust reads a record's text from disk when it isn't given: for a remote
  // folder fetch it here, or a file that's there would be recorded as gone.
  if (isRemote(root)) {
    records = await Promise.all(
      records.map(async (r) => (r.text !== undefined ? r : { ...r, text: await readFile(r.path).then((f) => (f.readOnly ? undefined : f.text), () => null) })),
    ).then((rs) => rs.filter((r) => r.text !== undefined) as HistoryRecord[]);
    if (!records.length) return;
  }
  try {
    const added = await invoke<number>("history_record", {
      root,
      records: records.map((r) => ({
        path: r.path,
        text: r.text ?? null,
        before: r.before ?? null,
        beforeKnown: r.before !== undefined,
        source: r.source,
        label: r.label ?? "",
        tag: r.tag ?? "",
      })),
    });
    if (added) listeners.forEach((l) => l());
  } catch (e) {
    console.warn(`Local History couldn't record: ${e}`);
  }
}

export const listHistory = (opts: { path?: string; since?: number } = {}, root = getState().root) =>
  root ? invoke<HistoryEntry[]>("history_list", { root, path: opts.path ?? null, since: opts.since ?? null }) : Promise.resolve([] as HistoryEntry[]);

export const readVersion = (hash: string, root = getState().root) => invoke<string>("history_read", { root, hash });

export const pruneHistory = (root: string) => invoke<number>("history_prune", { root }).catch(() => 0);
