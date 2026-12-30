import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { languageFor } from "./languages";
import { flatten, fromServer, symbolAt, symbolsInText, trail, type CodeSymbol } from "./symbols";

const read = (path: string, doc: string) => symbolsInText(EditorState.create({ doc, extensions: languageFor(path).support() }));
/** "class Shop 1-5", indented by depth. */
const show = (list: CodeSymbol[], depth = 0): string[] => list.flatMap((s) => [`${"  ".repeat(depth)}${s.kind} ${s.name} ${s.from}-${s.to}`, ...show(s.children, depth + 1)]);

describe("symbols without a language server", () => {
  it("TypeScript", () => {
    const doc = `export class Shop {
  name = "x"; go = () => 1;
  total(items: Item[]) {
    const n = 1;
    const add = (a: number) => a + n;
    return add(n);
  }
}
export const open = async () => {
  let x = 1;
};
const LIMIT = 5;
interface Item { price: number }
type Id = string;
export default function App() {}`;
    const got = read("a.ts", doc);
    expect(show(got)).toEqual([
      "class Shop 1-8", "  method go 2-2", "  method total 3-7", "    function add 5-5", "function open 9-11", "variable LIMIT 12-12", "type Item 13-13", "type Id 14-14", "function App 15-15",
    ]);
    expect([got[0].line, got[0].col]).toEqual([1, 14]);
    expect(symbolAt(got, 6)?.name).toBe("total");
    expect(symbolAt(got, 12)?.name).toBe("LIMIT");
    expect(symbolAt(got, 99)).toBeNull();
    expect(flatten(got).find((f) => f.symbol.name === "add")?.inside).toEqual(["Shop", "total"]);
  });
  it("Python", () => {
    expect(show(read("a.py", "class A:\n    @prop\n    def b(self):\n        pass\n\ndef c():\n    def d(): pass\n"))).toEqual(["class A 1-4", "  method b 3-4", "function c 6-7", "  function d 7-7"]);
  });
  it("Rust", () => {
    expect(show(read("a.rs", "struct S { a: u8 }\nimpl Draw for S {\n    fn go(&self) {}\n}\nmod tests {\n    fn t() {}\n}"))).toEqual([
      "class S 1-1", "class impl Draw for S 2-4", "  method go 3-3", "module tests 5-7", "  function t 6-6",
    ]);
  });
  it("Go, Java and C++", () => {
    expect(show(read("a.go", "type S struct{}\nfunc (s *S) Go() {}\nfunc main() {}"))).toEqual(["type S 1-1", "method Go 2-2", "function main 3-3"]);
    expect(show(read("A.java", "class A {\n  A() {}\n  void go() {}\n}"))).toEqual(["class A 1-4", "  method A 2-2", "  method go 3-3"]);
    expect(show(read("a.cpp", "class A {\n  void go() {}\n};\nint *A::run(int n) { return 0; }"))).toEqual(["class A 1-3", "  method go 2-2", "function A::run 4-4"]);
  });
  it("Markdown headings hold the ones below them", () => {
    expect(show(read("a.md", "# One\ntext\n## Two\n### Three\n## Four ##\n# Five"))).toEqual(["heading One 1-5", "  heading Two 3-4", "    heading Three 4-4", "  heading Four 5-5", "heading Five 6-6"]);
  });
  it("CSS rules, media queries included", () => {
    expect(show(read("a.css", ".a,\n.b { top: 0 }\n@media print { #c { top: 0 } }"))).toEqual(["class .a, .b 1-2", "class #c 3-3"]);
  });
  it("Swift and Ruby, line by line", () => {
    const swift = "import A\nfinal class Shop: Thing {\n    let x = 1\n    @MainActor func go(_ n: Int) {\n        if x { }\n    }\n    init() {}\n}\n\nextension Shop {\n}\nfunc top() {}";
    expect(show(read("a.swift", swift))).toEqual(["class Shop 2-8", "  method go 4-6", "  method init 7-7", "class extension Shop 10-11", "function top 12-12"]);
    expect(show(read("a.rb", "module M\n  def self.go\n    1\n  end\nend"))).toEqual(["module M 1-5", "  function self.go 2-4"]);
  });
  it("finds nothing in data", () => {
    expect(read("a.json", '{"a": 1}')).toEqual([]);
  });
});

describe("where the cursor is", () => {
  it("lists what's around a line, with what's beside each", () => {
    const got = read("a.ts", "class A {\n  go() {\n    x;\n  }\n  end() {}\n}\nfunction b() {}");
    expect(trail(got, 3).map((t) => [t.symbol.name, t.beside.map((s) => s.name)])).toEqual([["A", ["A", "b"]], ["go", ["go", "end"]]]);
    expect(trail(got, 1).map((t) => t.symbol.name)).toEqual(["A"]);
    expect(trail(got, 99)).toEqual([]);
    expect(symbolAt(got, 3)?.name).toBe("go");
    expect(symbolAt(got, 99)).toBeNull();
  });
});

describe("symbols from a server", () => {
  const range = (a: number, b: number, c = 0) => ({ start: { line: a, character: c }, end: { line: b, character: 9 } });
  it("nested, without a function's own variables", () => {
    const got = fromServer([
      { name: "go", kind: 12, range: range(5, 9), selectionRange: range(5, 5, 4), children: [{ name: "x", kind: 13, range: range(6, 6), selectionRange: range(6, 6) }, { name: "in", kind: 12, range: range(7, 8), selectionRange: range(7, 7) }] },
      { name: "A", kind: 5, range: range(0, 3), selectionRange: range(0, 0, 6), children: [{ name: "x", kind: 13, range: range(1, 1), selectionRange: range(1, 1) }] },
    ]);
    expect(show(got)).toEqual(["class A 1-4", "  variable x 2-2", "function go 6-10", "  function in 8-9"]);
    expect(got[1].col).toBe(5);
  });
  it("flat, put back together", () => {
    const flat = (name: string, kind: number, a: number, b: number) => ({ name, kind, location: { uri: "", range: range(a, b) } });
    expect(show(fromServer([flat("b", 6, 1, 2), flat("A", 5, 0, 4), flat("c", 12, 6, 7)]))).toEqual(["class A 1-5", "  method b 2-3", "function c 7-8"]);
  });
});
