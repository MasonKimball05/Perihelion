import { describe, expect, it } from "vitest";
import { decodeTokens } from "./tokenColors";

const legend = { tokenTypes: ["class", "variable", "keyword", "parameter"], tokenModifiers: ["declaration", "readonly", "deprecated"] };

describe("semantic tokens", () => {
  it("adds up lines and columns, also across tokens it doesn't color", () => {
    // class A at 0:6, a keyword at 0:10, x at 0:13, then y at 2:4
    expect(decodeTokens([0, 6, 1, 0, 1, 0, 4, 2, 2, 0, 0, 3, 1, 1, 0, 2, 4, 1, 3, 0], legend)).toEqual([
      { line: 0, character: 6, length: 1, color: "type" },
      { line: 0, character: 13, length: 1, color: "variable" },
      { line: 2, character: 4, length: 1, color: "param" },
    ]);
  });

  it("reads modifiers as bits", () => {
    expect(decodeTokens([0, 0, 1, 1, 0b011], legend)[0].color).toBe("constant");
    expect(decodeTokens([0, 0, 1, 0, 0b100], legend)[0].color).toBe("type deprecated");
    const many = { tokenTypes: ["variable"], tokenModifiers: [...Array.from({ length: 33 }, (_, i) => `m${i}`), "readonly"] };
    expect(decodeTokens([0, 0, 1, 0, 2 ** 33], many)[0].color).toBe("constant");
  });

  it("ignores types it doesn't know and a cut-off end", () => {
    expect(decodeTokens([0, 0, 1, 9, 0, 0, 1], legend)).toEqual([]);
  });
});
