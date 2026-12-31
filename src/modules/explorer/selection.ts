// Several rows of the explorer at once (pure): what a click with Shift picks,
// and which files an action on them is really about.

import { basename, dirname, joinPath } from "../../api";
import { canMoveInto } from "../../editor/movedPath";
import type { Move } from "../../editor/moveFiles";

/** Without what's inside a folder that's picked too: it goes where the folder goes. */
export function topMost(paths: string[]): string[] {
  return paths.filter((p) => !paths.some((other) => p.startsWith(other + "/")));
}

/** The rows from `a` to `b`, in either direction. Just `b` if `a` isn't on screen any more. */
export function between(rows: string[], a: string | null, b: string): string[] {
  const from = a === null ? -1 : rows.indexOf(a);
  const to = rows.indexOf(b);
  return from < 0 ? [b] : rows.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** The moves that put these in `dir`, leaving out what's there already. Null if none can go: a folder can't go into itself. */
export function movesInto(paths: string[], dir: string): Move[] | null {
  const all = topMost(paths);
  if (all.some((p) => dir === p || dir.startsWith(p + "/"))) return null;
  const moves = all.filter((p) => canMoveInto(p, dir)).map((p) => ({ from: p, to: joinPath(dir, basename(p)) }));
  return moves.length ? moves : null;
}

/** Where a copy goes: a folder pasted on itself lands beside itself. Null inside itself, where there'd be no end to it. */
export function copyInto(paths: string[], dir: string): string | null {
  const to = paths.length === 1 && paths[0] === dir ? dirname(dir) : dir;
  return paths.some((p) => to === p || to.startsWith(p + "/")) ? null : to;
}

/** "app.ts", or "3 items". */
export const nameOf = (paths: string[]) => (paths.length === 1 ? basename(paths[0]) : `${paths.length} items`);
