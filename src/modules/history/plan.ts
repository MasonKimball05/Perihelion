// What "undo" means in Local History (pure; history.test.ts): for each file a
// set of changes touched, the version to go back to (the one just before the
// first of those changes) and the version those changes left (to warn when
// the file has changed since).

import type { HistoryEntry } from "../../history";

export interface UndoStep {
  /** Relative to the project. */
  path: string;
  /** The version to restore; "" means the file didn't exist (undo = delete it). */
  restore: string;
  /** What the undone changes left; if the file differs now, someone changed it since. */
  left: string;
  /** Changes being undone in this file. */
  count: number;
}

/**
 * `entries` is a project's history, newest first; `pick` chooses the changes
 * to undo. Files whose earliest picked change has no version before it can't
 * be undone and are left out.
 */
export function undoPlan(entries: HistoryEntry[], pick: (e: HistoryEntry) => boolean): UndoStep[] {
  const byPath = new Map<string, HistoryEntry[]>();
  for (const e of entries) {
    const list = byPath.get(e.path) ?? [];
    list.push(e);
    byPath.set(e.path, list);
  }
  const steps: UndoStep[] = [];
  for (const [path, list] of byPath) {
    // list is newest first.
    const picked = list.map((e, i) => (pick(e) ? i : -1)).filter((i) => i >= 0);
    if (!picked.length) continue;
    const oldest = Math.max(...picked);
    const before = list[oldest + 1];
    if (!before) continue;
    steps.push({ path, restore: before.hash, left: list[Math.min(...picked)].hash, count: picked.length });
  }
  return steps.sort((a, b) => a.path.localeCompare(b.path));
}

/** One row of the project view: a local-model message's edits together, everything else one by one. */
export interface Group {
  key: string;
  t: number;
  source: string;
  label: string;
  tag?: string;
  entries: HistoryEntry[];
}

export function groupRecent(entries: HistoryEntry[]): Group[] {
  const groups: Group[] = [];
  const byTag = new Map<string, Group>();
  for (const e of entries) {
    if (e.source === "before") continue; // the starting point, not a change
    if (e.source === "local-ai" && e.tag) {
      const g = byTag.get(e.tag);
      if (g) {
        g.entries.push(e);
        continue;
      }
      const ng: Group = { key: `tag:${e.tag}`, t: e.t, source: e.source, label: e.label ?? "", tag: e.tag, entries: [e] };
      byTag.set(e.tag, ng);
      groups.push(ng);
      continue;
    }
    groups.push({ key: `${e.path}:${e.t}`, t: e.t, source: e.source, label: e.label ?? "", entries: [e] });
  }
  return groups;
}

export const SOURCE_LABEL: Record<string, string> = {
  save: "Saved",
  replace: "Replace in Files",
  "local-ai": "Local AI",
  outside: "Changed outside Perihelion",
  restore: "Restored",
  before: "Before",
};
