// Bookmarks: marked lines, per file, remembered with the folder's session. The
// editor draws them and moves them along with your edits
// (editor/bookmarkMarks.ts); the commands are in modules/bookmarks.

import type { ChangeSet, Text } from "@codemirror/state";
import { isLocalPath } from "./api";
import { sessionPartChanged } from "./sessionParts";

/** 1-based lines, in order, by file. */
export type Bookmarks = Map<string, number[]>;

let byPath: Bookmarks = new Map();
const listeners = new Set<(path: string | null) => void>();

/** Runs `f(path)` when a file's bookmarks change other than by editing (`null`: every file's). */
export function onBookmarksChange(f: (path: string | null) => void) {
  listeners.add(f);
  return () => void listeners.delete(f);
}
const changed = (path: string | null) => listeners.forEach((f) => f(path));

export const bookmarksIn = (path: string) => byPath.get(path) ?? [];
export const allBookmarks = () => byPath;

/** `quiet` when the editor already shows them there. */
export function setBookmarks(path: string, lines: number[], quiet = false) {
  const next = [...new Set(lines)].sort((a, b) => a - b);
  if (next.join() === bookmarksIn(path).join()) return;
  if (next.length) byPath.set(path, next);
  else byPath.delete(path);
  sessionPartChanged();
  if (!quiet) changed(path);
}

export function toggleBookmark(path: string, line: number) {
  const lines = bookmarksIn(path);
  setBookmarks(path, lines.includes(line) ? lines.filter((l) => l !== line) : [...lines, line]);
}

export function clearBookmarks() {
  byPath = new Map();
  sessionPartChanged();
  changed(null);
}

/** Files moved: their bookmarks move with them. */
export function repathBookmarks(where: (path: string) => string) {
  byPath = new Map([...byPath].map(([p, l]) => [where(p), l]));
  sessionPartChanged();
  changed(null);
}

export const snapshotBookmarks = () => (byPath.size ? Object.fromEntries(byPath) : undefined);

/** Reads bookmarks back from a session file, dropping anything malformed. */
export function parseBookmarks(raw: unknown): Bookmarks {
  const out: Bookmarks = new Map();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [path, list] of Object.entries(raw)) {
    if (!isLocalPath(path) || !Array.isArray(list)) continue;
    const lines = [...new Set(list.filter((l): l is number => Number.isInteger(l) && l >= 1))].sort((a, b) => a - b);
    if (lines.length) out.set(path, lines);
  }
  return out;
}

export function loadBookmarks(saved: unknown) {
  byPath = parseBookmarks(saved);
  changed(null);
}

export interface Place {
  path: string;
  line: number;
}

/** Every bookmark, by file and then line. */
export const inOrder = (all: Bookmarks): Place[] => [...all].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([path, lines]) => lines.map((line) => ({ path, line })));

/** The bookmarks to try, nearest first, going down (1) or up (-1) from here and round again. */
export function onwards(all: Bookmarks, here: Place | null, by: 1 | -1): Place[] {
  const list = inOrder(all);
  if (by < 0) list.reverse();
  if (!here) return list;
  const after = (p: Place) => (p.path === here.path ? (p.line - here.line) * by > 0 : p.path > here.path === by > 0);
  return [...list.filter(after), ...list.filter((p) => !after(p))];
}

/**
 * Where marked lines are after an edit. A line you delete takes its bookmark
 * with it; one that's replaced (reformatted, or changed on disk) keeps it.
 */
export function follow(lines: number[], before: Text, changes: ChangeSet, after: Text, deleting: boolean): number[] {
  const out: number[] = [];
  for (const n of lines) {
    if (n > before.lines) continue;
    const { from, to } = before.line(n);
    let whole = false;
    changes.iterChangedRanges((a, b) => {
      if (a <= from && b >= to && (a < from || b > to)) whole = true;
    });
    if (whole && deleting) continue;
    out.push(whole ? Math.min(n, after.lines) : after.lineAt(changes.mapPos(from, 1)).number);
  }
  return [...new Set(out)];
}
