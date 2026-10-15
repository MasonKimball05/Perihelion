// F8 / ⇧F8: walk the current file's problems, wrapping at the ends. Errors
// and warnings only when there are any, so hints don't get in the way.

import type { Diagnostic } from "../store";

/** The problem after (or before) line:col, or null when the file has none. */
export function stepProblem(list: Diagnostic[], line: number, col: number, dir: 1 | -1): Diagnostic | null {
  const serious = list.filter((d) => d.severity === "error" || d.severity === "warning");
  const pool = [...(serious.length ? serious : list)].sort((a, b) => a.line - b.line || a.col - b.col);
  if (!pool.length) return null;
  const cmp = (d: Diagnostic) => (d.line - line) * 1e6 + (d.col - col);
  if (dir === 1) return pool.find((d) => cmp(d) > 0) ?? pool[0];
  return [...pool].reverse().find((d) => cmp(d) < 0) ?? pool[pool.length - 1];
}
