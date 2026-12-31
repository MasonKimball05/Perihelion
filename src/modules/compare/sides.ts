// What a compare tab shows on each side. A side is named by a string, as tabs
// are saved with the folder's session: a file's path, "@saved" and a path for
// that file as it is on disk, or "@text" and a number for text that only lives
// in this window. That text may be your clipboard, so it's never saved.

import { basename } from "../../api";

export interface HeldText {
  name: string;
  /** The file it's from or for, for its colors. */
  path: string;
  /** null: nothing yet, so the side is a box to paste into. */
  text: string | null;
}

const held = new Map<string, HeldText>();
let next = 1;

/** Keeps a text for a side. */
export function hold(t: HeldText): string {
  const side = `@text/${next++}`;
  held.set(side, t);
  return side;
}
export const heldText = (side: string) => held.get(side);

export type Side = { kind: "file" | "saved"; path: string } | { kind: "text"; held: HeldText | undefined };

export function readSide(side: string): Side {
  if (side.startsWith("@text/")) return { kind: "text", held: held.get(side) };
  if (side.startsWith("@saved/")) return { kind: "saved", path: side.slice("@saved/".length) };
  return { kind: "file", path: side };
}
export const savedSide = (path: string) => `@saved/${path}`;

export function sideName(side: string, relative: (path: string) => string): string {
  const s = readSide(side);
  if (s.kind === "text") return s.held?.name ?? "Text that wasn't kept";
  return s.kind === "saved" ? `${relative(s.path)} (saved)` : relative(s.path);
}

const short = (side: string) => {
  const s = readSide(side);
  return s.kind === "text" ? (s.held?.name ?? "Text") : s.kind === "saved" ? "Saved" : basename(s.path);
};
export const tabTitle = (left: string, right: string) => `${short(left)} ↔ ${short(right)}`;
