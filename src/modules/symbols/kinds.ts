import type { SymbolKind } from "../../editor/symbols";

export const KIND_LABEL: Record<SymbolKind, string> = {
  class: "class", function: "function", method: "method", variable: "variable", type: "type", module: "module", heading: "heading",
};
/** The letter in the outline's badge. */
export const KIND_LETTER: Record<SymbolKind, string> = { class: "C", function: "ƒ", method: "m", variable: "v", type: "T", module: "M", heading: "#" };
