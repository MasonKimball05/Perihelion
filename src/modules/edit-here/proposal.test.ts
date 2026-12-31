import { describe, expect, it } from "vitest";
import { changedLines, codeIn, editPrompt, sameIndent } from "./proposal";

const request = { root: "/p", path: "/p/src/a.ts", fromLine: 3, toLine: 4, code: "  a();\n  b();", language: "typescript", instruction: " swap them " };

describe("asking for a change", () => {
  it("says where, what, and the lines as they are", () => {
    const p = editPrompt(request);
    expect(p).toContain("lines 3-4 of src/a.ts");
    expect(p).toContain("What to do: swap them");
    expect(p).toContain("```typescript\n  a();\n  b();\n```");
    expect(p).not.toContain("lines before");
  });
  it("gives a local model what's around them", () => {
    const p = editPrompt(request, { before: "function f() {", after: "" });
    expect(p).toContain("```typescript\nfunction f() {\n```");
    expect(p).not.toContain("lines after");
  });
});

describe("the code in an answer", () => {
  it("is what's in the code block", () => {
    expect(codeIn("```ts\nx\n```")).toBe("x");
    expect(codeIn("Here:\r\n\r\n```\r\na\r\n\r\nb\r\n```\r\nDone.")).toBe("a\n\nb");
    expect(codeIn("```\n```")).toBe("");
  });
  it("keeps code blocks inside it", () => {
    expect(codeIn("````md\n```js\nx\n```\n````")).toBe("```js\nx\n```");
  });
  it("is nothing without one, or if it's cut off", () => {
    expect(codeIn("I can't do that.")).toBeNull();
    expect(codeIn("```ts\nhalf")).toBeNull();
  });
  it("gets its indentation back", () => {
    expect(sameIndent("    a\n      b", "a\n  c\n\nd")).toBe("    a\n      c\n\n    d");
    expect(sameIndent("  a", "  b")).toBe("  b");
    expect(sameIndent("a", "b")).toBe("b");
    expect(sameIndent("\ta", "b")).toBe("\tb");
  });
});

describe("which lines change", () => {
  const apply = (old: string, text: string) => changedLines(old, text).map((c) => [old.slice(c.from, c.to), c.added]);
  it("shows only those", () => {
    expect(apply("a\nb\nc", "a\nX\nc")).toEqual([["b", "X"]]);
    expect(apply("a\nb\nc", "a\nc")).toEqual([["b", null]]);
    expect(apply("a", "")).toEqual([["a", null]]);
    expect(apply("a", "a")).toEqual([]);
  });
  it("adds lines in the middle and at the end", () => {
    expect(changedLines("a\nc", "a\nb\nc")).toEqual([{ from: 2, to: 2, added: "b" }]);
    expect(changedLines("a", "a\nb").map((c) => c.added)).toEqual([expect.stringContaining("b")]);
  });
});
