// Partial staging: which lines a hunk button or a selection means, in the form
// src-tauri/src/hunks.rs expects. Rust reads both sides of the diff itself,
// builds the patch and runs `git apply`; the UI only says which lines (1-based,
// inclusive ranges on the old and/or new side) and fingerprints the two texts
// it showed, so a file that changed since is refused rather than patched at
// the wrong place.

import type { Text } from "@codemirror/state";

export type LineRange = [number, number];

export interface LineSelection {
  old: LineRange[];
  new: LineRange[];
  /** Take every hunk the ranges touch entirely (hunk buttons), not just the lines. */
  whole: boolean;
}

export type HunkAction = "stage" | "unstage" | "discard";

/**
 * FNV-1a (32-bit) over the UTF-8 bytes of `a`, a 0xff byte, then `b`, as 8 hex
 * digits. Must match `fingerprint` in src-tauri/src/hunks.rs.
 */
export function fingerprint(a: string, b: string): string {
  const enc = new TextEncoder();
  let h = 0x811c9dc5;
  const feed = (byte: number) => {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  enc.encode(a).forEach(feed);
  feed(0xff);
  enc.encode(b).forEach(feed);
  return h.toString(16).padStart(8, "0");
}

/**
 * The lines a chunk side covers. @codemirror/merge chunks start at a line
 * start and end one past the last changed line's end (possibly past the end of
 * the document); an empty side has to === from.
 */
export function chunkLines(doc: Text, from: number, to: number): LineRange | null {
  if (to <= from) return null;
  const first = doc.lineAt(Math.min(from, doc.length)).number;
  const last = doc.lineAt(Math.min(to - 1, doc.length)).number;
  return [first, Math.max(first, last)];
}

/** The whole hunk a merge-view chunk shows. */
export function chunkSelection(chunk: { fromA: number; toA: number; fromB: number; toB: number }, a: Text, b: Text): LineSelection {
  const o = chunkLines(a, chunk.fromA, chunk.toA);
  const n = chunkLines(b, chunk.fromB, chunk.toB);
  return { old: o ? [o] : [], new: n ? [n] : [], whole: true };
}

/**
 * Lines touched by an editor's selection. A range ending at the very start of
 * a line doesn't include that line (that's how a triple-click or a drag down
 * to the next line looks). An empty range (a cursor) counts as its line.
 */
export function selectedLines(doc: Text, ranges: readonly { from: number; to: number }[]): LineRange[] {
  return ranges.map((r) => {
    const first = doc.lineAt(r.from).number;
    let last = doc.lineAt(r.to).number;
    if (r.to > r.from && last > first && doc.line(last).from === r.to) last--;
    return [first, last] as LineRange;
  });
}

/** Do any of these selections cover lines (as opposed to being empty cursors)? */
export function hasRealSelection(ranges: readonly { from: number; to: number }[]): boolean {
  return ranges.some((r) => r.to > r.from);
}
