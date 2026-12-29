import { describe, expect, it } from "vitest";
import { EditorState, Text } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { languageFor } from "./languages";
import { scanBrackets, skippedRanges } from "./bracketColors";

const doc = (s: string) => Text.of(s.split("\n"));
/** Each bracket's colour as "<char><colour>", "x" for unmatched. */
function colours(src: string, skipped: [number, number][] = [], stack = "") {
  const d = doc(src);
  return scanBrackets(d, 0, d.length, stack, skipped).marks.map((m) => src[m.pos] + (m.color < 0 ? "x" : m.color)).join(" ");
}

describe("scanBrackets", () => {
  it("gives each nesting level the next colour, and pairs share one", () => {
    expect(colours("f(a[b{c}], (d))")).toBe("(0 [1 {2 }2 ]1 (1 )1 )0");
  });

  it("cycles after three levels", () => {
    expect(colours("((((x))))")).toBe("(0 (1 (2 (0 )0 )2 )1 )0");
  });

  it("marks a closer that matches nothing, or the wrong opener", () => {
    expect(colours("a) (b]")).toBe(")x (0 ]x");
  });

  it("recovers from a stray opener: the closer still finds its pair", () => {
    // Wrapping an expression leaves "(" unclosed for a moment; "}" still closes "{".
    expect(colours("{ f( } [x]")).toBe("{0 (1 }0 [0 ]0");
  });

  it("skips brackets in strings and comments", () => {
    const src = 'f("(", x) # )';
    const str = src.indexOf('"(');
    const comment = src.indexOf("#");
    expect(colours(src, [[str, str + 3], [comment, src.length]])).toBe("(0 )0");
  });

  it("carries depth across lines and from a checkpoint's stack", () => {
    expect(colours("a {\n  b(\n  )\n}")).toBe("{0 (1 )1 }0");
    expect(colours("x)\n}", [], "{(")).toBe(")1 }0");
  });

  it("reports the open brackets at each line start (the checkpoints)", () => {
    const d = doc("{\n(\n)\n}");
    const seen: [number, string][] = [];
    scanBrackets(d, 0, d.length, "", [], (line, s) => seen.push([line, s]));
    expect(seen).toEqual([[2, "{"], [3, "{("], [4, "{"]]);
  });
});

describe("brackets in real code", () => {
  /** Colours for a file, skipping what that language's highlighter calls strings and comments. */
  function inFile(path: string, src: string) {
    const first = EditorState.create({ doc: src, extensions: languageFor(path).support() });
    ensureSyntaxTree(first, src.length, 5000);
    const state = first.update({}).state; // syntaxTree() only sees the finished parse from the next state on
    return scanBrackets(state.doc, 0, src.length, "", skippedRanges(state, 0, src.length)).marks.map((m) => src[m.pos] + (m.color < 0 ? "x" : m.color)).join(" ");
  }

  it("skips template literals and regexes in TypeScript", () => {
    expect(inFile("a.ts", "f(`(${x}`, /\\(/)")).toBe("(0 {1 }1 )0");
  });

  it("skips f-strings in Python", () => {
    expect(inFile("a.py", 'print(f"{x})")')).toBe("(0 {1 }1 )0");
  });

  it("skips Swift string interpolation's own parentheses", () => {
    expect(inFile("a.swift", 'print("(\\(x)")')).toBe("(0 )0");
  });
});
