// Tests for applying language-server edits (rename, format) to text.
// Run with `npm run test:ui`.

import { describe, expect, it } from "vitest";
import { ChangeSet, Text } from "@codemirror/state";
import {
  applyTextEdits,
  groupLocations,
  lineStarts,
  lineText,
  normalizeLocations,
  offsetAt,
  resolveEdits,
  summarizeOps,
  workspaceEditOps,
  type TextEdit,
} from "./edits";
import { languageSetting, DEFAULT_SETTINGS, parseSettings } from "../settings";

const edit = (sl: number, sc: number, el: number, ec: number, newText: string): TextEdit => ({
  range: { start: { line: sl, character: sc }, end: { line: el, character: ec } },
  newText,
});
const at = (text: string, line: number, character: number) => offsetAt(text, lineStarts(text), { line, character });

describe("LSP positions → offsets", () => {
  it("counts lines and UTF-16 code units", () => {
    const text = "ab\ncd\n";
    expect(at(text, 0, 0)).toBe(0);
    expect(at(text, 1, 1)).toBe(4);
    expect(at(text, 2, 0)).toBe(6); // the empty last line
    // "😀" is two UTF-16 code units: LSP's character 2 is just after it.
    const emoji = "x = '😀'.y\nz";
    expect(at(emoji, 0, 7)).toBe(7);
    expect(emoji.slice(at(emoji, 0, 5), at(emoji, 0, 7))).toBe("😀");
  });

  it("clamps past the end of a line or the file", () => {
    const text = "ab\ncd";
    expect(at(text, 0, 99)).toBe(2); // stops before the line break
    expect(at(text, 9, 0)).toBe(5);
    expect(at(text, -1, 3)).toBe(0);
  });

  it("treats \\r\\n and lone \\r as one line break", () => {
    const crlf = "ab\r\ncd\r\nef";
    expect(lineStarts(crlf)).toEqual([0, 4, 8]);
    expect(at(crlf, 1, 0)).toBe(4);
    expect(at(crlf, 0, 99)).toBe(2); // not between \r and \n
    expect(lineStarts("a\rb")).toEqual([0, 2]);
  });
});

describe("applying TextEdits", () => {
  it("applies edits that arrive out of order against the original text", () => {
    const text = "def greet():\n    pass\n\ngreet()\n";
    const edits = [edit(3, 0, 3, 5, "welcome"), edit(0, 4, 0, 9, "welcome")];
    expect(applyTextEdits(text, edits)).toBe("def welcome():\n    pass\n\nwelcome()\n");
  });

  it("keeps array order for inserts at one position, before a replacement there", () => {
    const text = "abc";
    expect(applyTextEdits(text, [edit(0, 1, 0, 1, "1"), edit(0, 1, 0, 1, "2")])).toBe("a12bc");
    expect(applyTextEdits(text, [edit(0, 1, 0, 2, "X"), edit(0, 1, 0, 1, "+")])).toBe("a+Xc");
  });

  it("handles multi-line edits and deletions (a formatter's usual output)", () => {
    const text = "x=1\n\n\n\ny = 2\n";
    expect(applyTextEdits(text, [edit(0, 0, 1, 0, "x = 1\n"), edit(1, 0, 3, 0, "")])).toBe("x = 1\n\ny = 2\n");
  });

  it("refuses overlapping edits", () => {
    expect(() => applyTextEdits("abcdef", [edit(0, 0, 0, 3, "x"), edit(0, 2, 0, 4, "y")])).toThrow(/Overlapping/);
  });

  it("produces changes CodeMirror accepts in one transaction", () => {
    const text = "one two\nthree\n";
    const edits = [edit(1, 0, 1, 5, "3"), edit(0, 4, 0, 7, "2"), edit(0, 0, 0, 0, "#")];
    const changes = resolveEdits(text, edits);
    const doc = Text.of(text.split("\n"));
    expect(ChangeSet.of(changes, doc.length).apply(doc).toString()).toBe(applyTextEdits(text, edits));
    expect(applyTextEdits(text, edits)).toBe("#one 2\n3\n");
  });

  it("drops no-op edits", () => {
    expect(resolveEdits("abc", [edit(0, 1, 0, 1, "")])).toEqual([]);
  });

  it("edits a CRLF file without breaking its line endings", () => {
    expect(applyTextEdits("a = 1\r\nb = a\r\n", [edit(0, 0, 0, 1, "x"), edit(1, 4, 1, 5, "x")])).toBe("x = 1\r\nb = x\r\n");
  });
});

describe("WorkspaceEdit", () => {
  const a = "file:///p/a.py";
  const b = "file:///p/b.py";

  it("flattens the `changes` form, skipping empty files", () => {
    const ops = workspaceEditOps({ changes: { [a]: [edit(0, 0, 0, 1, "x")], [b]: [] } });
    expect(ops).toEqual([{ kind: "edit", uri: a, version: null, edits: [edit(0, 0, 0, 1, "x")] }]);
  });

  it("prefers documentChanges, keeps resource operations in order, and merges runs per file", () => {
    const ops = workspaceEditOps({
      changes: { [b]: [edit(0, 0, 0, 0, "ignored")] },
      documentChanges: [
        { textDocument: { uri: a, version: 3 }, edits: [edit(0, 0, 0, 1, "x")] },
        { textDocument: { uri: a, version: 3 }, edits: [edit(1, 0, 1, 1, "y")] },
        { kind: "rename", oldUri: a, newUri: b },
        { textDocument: { uri: b, version: null }, edits: [edit(2, 0, 2, 1, "z")] },
        { kind: "create", uri: "file:///p/c.py", options: { ignoreIfExists: true } },
      ],
    });
    expect(ops.map((o) => o.kind)).toEqual(["edit", "rename", "edit", "create"]);
    expect(ops[0]).toMatchObject({ uri: a, version: 3 });
    expect(ops[0].kind === "edit" && ops[0].edits.length).toBe(2);
    expect(summarizeOps(ops)).toEqual({ edits: 3, files: 3 });
  });

  it("counts places and files for the rename summary", () => {
    const ops = workspaceEditOps({
      changes: { [a]: [edit(0, 0, 0, 1, "x"), edit(2, 0, 2, 1, "x")], [b]: [edit(0, 0, 0, 1, "x")] },
    });
    expect(summarizeOps(ops)).toEqual({ edits: 3, files: 2 });
    expect(workspaceEditOps(null)).toEqual([]);
  });
});

describe("locations", () => {
  const r = (line: number, c: number) => ({ start: { line, character: c }, end: { line, character: c + 3 } });

  it("normalizes Location, Location[] and LocationLink[]", () => {
    expect(normalizeLocations(null)).toEqual([]);
    expect(normalizeLocations({ uri: "u", range: r(1, 0) })).toEqual([{ uri: "u", range: r(1, 0) }]);
    expect(normalizeLocations([{ targetUri: "u", targetRange: r(0, 0), targetSelectionRange: r(2, 4) }])).toEqual([{ uri: "u", range: r(2, 4) }]);
  });

  it("groups by file in first-seen order, sorted, without duplicates", () => {
    const groups = groupLocations([
      { uri: "b", range: r(5, 0) },
      { uri: "a", range: r(3, 2) },
      { uri: "b", range: r(1, 0) },
      { uri: "b", range: r(5, 0) },
    ]);
    expect(groups).toEqual([
      { uri: "b", ranges: [r(1, 0), r(5, 0)] },
      { uri: "a", ranges: [r(3, 2)] },
    ]);
  });

  it("reads a line's text without its line break", () => {
    const text = "first\r\nsecond\nthird";
    const s = lineStarts(text);
    expect([0, 1, 2, 3].map((l) => lineText(text, s, l))).toEqual(["first", "second", "third", ""]);
  });
});

describe("per-language settings", () => {
  it("lets a [language] block override a setting", () => {
    expect(languageSetting(DEFAULT_SETTINGS, "python", "formatOnSave")).toBe(false);
    const s = parseSettings(`{ "tabSize": 2, "[python]": { "formatOnSave": true, "tabSize": 4 } }`);
    expect(languageSetting(s, "python", "formatOnSave")).toBe(true);
    expect(languageSetting(s, "python", "tabSize")).toBe(4);
    expect(languageSetting(s, "go", "formatOnSave")).toBe(false);
    expect(languageSetting(s, "go", "tabSize")).toBe(2);
  });
});
