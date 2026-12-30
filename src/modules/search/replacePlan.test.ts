import { describe, expect, it } from "vitest";
import { applyTextEdits } from "../../lsp/edits";
import { countMatches, editsFor, kept, matchKey, stillThere, type ReplaceMatch } from "./replacePlan";

const m = (line: number, start: number, text: string, insert: string): ReplaceMatch => ({ line, start, end: start + text.length, text, insert, before: "", after: "" });

describe("replace across files", () => {
  const text = "foo foo\r\nbar foo\n";
  const matches = [m(0, 0, "foo", "a$1"), m(0, 4, "foo", ""), m(1, 4, "foo", "x\ny")];

  it("makes exactly the edits shown, keeping line ends", () => {
    expect(applyTextEdits(text, editsFor(matches))).toBe("a$1 \r\nbar x\ny\n");
  });

  it("leaves out what's unticked and what wouldn't change", () => {
    const files = [{ path: "a", matches }, { path: "b", matches: [m(0, 0, "x", "x")] }];
    const left = kept(files, new Set([matchKey("a", matches[1])]));
    expect(left.map((f) => f.path)).toEqual(["a"]);
    expect(countMatches(left)).toBe(2);
  });

  it("notices a file that changed since the search", () => {
    expect(stillThere(text, matches)).toBe(true);
    expect(stillThere("fob foo\r\nbar foo\n", matches)).toBe(false);
    expect(stillThere("foo foo", matches)).toBe(false);
    expect(stillThere("foo foo\nbar fo", matches)).toBe(false);
  });
});
