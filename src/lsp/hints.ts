// Reads a language server's inline hints (pure; drawn by inlayHints.ts).

import type { LspPosition } from "./positions";

export interface LspHint {
  position: LspPosition;
  label: string | { value: string }[];
  /** 1 a type, 2 a parameter's name. */
  kind?: 1 | 2;
  paddingLeft?: boolean;
  paddingRight?: boolean;
}

export type HintSetting = "off" | "names" | "all";

export interface Hint {
  position: LspPosition;
  /** What's shown, cut short if it's long; `full` is all of it. */
  text: string;
  full: string;
  /** Goes before what follows it (a parameter's name), not after what it's about (a type). */
  before: boolean;
}

const LONGEST = 40;

/** The hints to show, in the order they come in the file. */
export function readHints(hints: LspHint[], show: HintSetting): Hint[] {
  if (show === "off") return [];
  return hints
    .filter((h) => show === "all" || h.kind === 2)
    .flatMap((h) => {
      const label = (typeof h.label === "string" ? h.label : h.label.map((p) => p.value).join("")).replace(/\s+/g, " ");
      if (!label.trim()) return [];
      // ": number" goes right after the name, as you'd write it.
      const full = `${h.paddingLeft && !label.startsWith(":") ? " " : ""}${label}${h.paddingRight ? " " : ""}`;
      return [{ position: h.position, full, text: full.length > LONGEST ? `${full.slice(0, LONGEST - 1)}…` : full, before: h.kind === 2 }];
    })
    .sort((a, b) => a.position.line - b.position.line || a.position.character - b.position.character);
}
