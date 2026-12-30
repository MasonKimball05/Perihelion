// Semantic tokens, the pure half: what a language server says each name is
// (a type, a parameter, a constant), turned into a color class.
//
// The answer is a flat list of numbers, five per token: lines down from the
// token before, columns along (from it, or from the line's start on a new
// line), length, type and modifiers. The last two are positions in lists the
// server gave when it started.

export interface TokenLegend {
  tokenTypes: string[];
  tokenModifiers: string[];
}
export interface ColorToken {
  /** 0-based. */
  line: number;
  character: number;
  length: number;
  color: string;
}

const COLORS: Record<string, string> = {
  namespace: "type", type: "type", class: "type", enum: "type", interface: "type", struct: "type", typeParameter: "type",
  concept: "type", builtinType: "type", typeAlias: "type", union: "type", trait: "type",
  function: "fn", method: "fn", member: "fn", macro: "fn", decorator: "fn",
  parameter: "param", variable: "variable", property: "prop", event: "prop",
  enumMember: "constant", const: "constant", static: "constant", constParameter: "constant",
  // Only names: strings, numbers and keywords already have their colors from the
  // syntax. A server's "comment" is code that's switched off (#if 0).
  comment: "comment",
};

/** The color for one token; null leaves the syntax's own. */
export function colorOf(type: string | undefined, modifiers: string[]): string | null {
  const color = type !== undefined && Object.prototype.hasOwnProperty.call(COLORS, type) ? COLORS[type] : null;
  if (type === "variable" && modifiers.includes("readonly")) return "constant";
  return color;
}

export function decodeTokens(data: ArrayLike<number>, legend: TokenLegend): ColorToken[] {
  const out: ColorToken[] = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    line += data[i];
    character = data[i] ? data[i + 1] : character + data[i + 1];
    const bits = data[i + 4];
    // Not `bits & (1 << n)`: a server can have more than 31 modifiers.
    const modifiers = bits ? legend.tokenModifiers.filter((_, n) => Math.floor(bits / 2 ** n) % 2 === 1) : [];
    const color = colorOf(legend.tokenTypes[data[i + 3]], modifiers);
    if (color) out.push({ line, character, length: data[i + 2], color: modifiers.includes("deprecated") ? `${color} deprecated` : color });
  }
  return out;
}
