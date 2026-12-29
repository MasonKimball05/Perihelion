import { describe, expect, it } from "vitest";
import { closes, columnsOf, guideColumns, indentStep, scopeLines } from "./indent";

const file = (text: string) => {
  const lines = text.split("\n");
  return { at: (n: number) => lines[n - 1], count: lines.length };
};
const scopes = (text: string, n: number) => {
  const f = file(text);
  return scopeLines(f.at, f.count, n, 4).map((i) => f.at(i).trim());
};

const PY = `class Shop:
    # prices
    def total(
        self,
        items,
    ) -> int:
        for i in items:
            if i.ok:
                n += 1

        return n

    def next(self):
        pass
x = 1`;

describe("indentation", () => {
  it("counts columns, tabs to the next stop", () => {
    expect([columnsOf("  x", 4), columnsOf("\tx", 4), columnsOf("  \tx", 4), columnsOf("   ", 4), columnsOf("", 4)]).toEqual([2, 4, 4, -1, -1]);
  });
  it("finds the file's own step", () => {
    const step = (t: string) => indentStep(file(t).at, file(t).count, 4, 4);
    expect(step("a {\n  b {\n    c\n  }\n}")).toBe(2);
    expect(step(PY)).toBe(4);
    expect(step("a\nb")).toBe(4);
  });
  it("carries guides across blank lines, to the shallower side", () => {
    const f = file(PY);
    expect([10, 12].map((n) => guideColumns(f.at, f.count, n, 4))).toEqual([8, 4]);
  });
});

describe("the lines a line is inside of", () => {
  it("goes through a signature over several lines to where it starts", () => {
    expect(scopes(PY, 9)).toEqual(["class Shop:", "def total(", "for i in items:", "if i.ok:"]);
    expect(scopes(PY, 11)).toEqual(["class Shop:", "def total("]);
  });
  it("takes a blank line with what follows, and the top level has none", () => {
    expect(scopes(PY, 12)).toEqual(["class Shop:"]);
    expect(scopes(PY, 15)).toEqual([]);
    expect(scopes(PY, 1)).toEqual([]);
  });
  it("skips lines that say nothing: return (, tags in JSX, calls, chains", () => {
    const tsx = "function View() {\n  return (\n    <div\n      className='a'\n    >\n      {list.map((x) => {\n        Promise.all(\n          x\n            .go(),\n        );\n      })}\n    </div>\n  );\n}";
    expect(scopes(tsx, 9)).toEqual(["function View() {", "{list.map((x) => {"]);
    const html = file("<body>\n  <main>\n    <p>x</p>\n  </main>\n</body>");
    expect(scopeLines(html.at, html.count, 3, 4, true)).toEqual([1, 2]);
    expect(scopeLines(html.at, html.count, 3, 4)).toEqual([]);
  });
  it("finds the header above a brace on its own line", () => {
    expect(scopes("class A\n{\n    void Go(int n)\n    {\n        run();\n    }\n}", 5)).toEqual(["class A", "void Go(int n)"]);
  });
  it("puts else with its if, and ignores comments", () => {
    const ts = "function f() {\n// odd\n  if (a) {\n    b();\n  } else {\n    c();\n  }\n}";
    expect(scopes(ts, 6)).toEqual(["function f() {", "if (a) {"]);
    expect(scopes(ts, 7)).toEqual(["function f() {", "if (a) {"]);
    expect(scopes(ts, 8)).toEqual(["function f() {"]);
    const f = file(ts);
    expect([closes(f.at, 3, 7, 4), closes(f.at, 3, 6, 4), closes(f.at, 1, 7, 4), closes(f.at, 1, 8, 4)]).toEqual([true, false, false, true]);
    expect(scopes("@media print {\n  #menu {\n    top: 0;\n  }\n}", 3)).toEqual(["@media print {", "#menu {"]);
  });
});
