import { snippet } from "@codemirror/autocomplete";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { less } from "@codemirror/lang-less";
import { sass } from "@codemirror/lang-sass";
import { ensureSyntaxTree, indentUnit, syntaxTree } from "@codemirror/language";
import { EditorState, type Extension, type TransactionSpec } from "@codemirror/state";
import * as emmet from "emmet";
import { describe, expect, it, vi } from "vitest";
import { abbreviationAt, syntaxOf } from "./emmet";

const LANGUAGES: Record<string, Extension> = {
  html: html(),
  typescriptreact: javascript({ jsx: true, typescript: true }),
  css: css(),
  scss: sass(),
  sass: sass({ indented: true }),
  less: less(),
};

/** What Tab leaves with the cursor at "|"; null when it isn't an abbreviation. */
function tab(id: string, text: string): string | null {
  const at = text.indexOf("|");
  let state = EditorState.create({ doc: text.replace("|", ""), selection: { anchor: at }, extensions: [LANGUAGES[id], indentUnit.of("  ")] });
  ensureSyntaxTree(state, state.doc.length, 5000); // however busy the computer is
  const found = abbreviationAt(state, syntaxOf(id)!, emmet);
  if (!found) return null;
  const view = { get state() { return state; }, dispatch: (...tr: TransactionSpec[]) => void (state = state.update(...tr).state) };
  snippet(found.template)(view as unknown as Parameters<ReturnType<typeof snippet>>[0], null, found.from, found.to);
  return state.doc.toString();
}

describe("Emmet expands", () => {
  it("in HTML, with the file's indentation", () => {
    expect(tab("html", "<div>\n  ul>li*2|\n</div>")).toBe("<div>\n  <ul>\n    <li></li>\n    <li></li>\n  </ul>\n</div>");
    expect(tab("html", "section|")).toBe("<section></section>");
    expect(tab("html", "<p>see a.link|</p>")).toBe('<p>see <a href="" class="link"></a></p>');
    expect(tab("html", "li{a \\$ {x}|}")).toContain("<li>");
    expect(tab("html", "!|")).toContain("<!DOCTYPE html>");
    expect(tab("html", "my-card>p|")).toBe("<my-card>\n  <p></p>\n</my-card>");
  });
  it("in JSX, with className and closed tags", () => {
    expect(tab("typescriptreact", "const a = <div>p.big|</div>;")).toBe('const a = <div><p className="big"></p></div>;');
    expect(tab("typescriptreact", "function f() {\n  return (\n    div.a|\n  );\n}")).toBe('function f() {\n  return (\n    <div className="a"></div>\n  );\n}');
    expect(tab("typescriptreact", "const a = <div>Card>br|</div>;")).toBe("const a = <div><Card><br /></Card></div>;");
    expect(tab("typescriptreact", "const a = <div>li{x|}</div>;")).toBe("const a = <div><li>x</li></div>;");
  });
  it("in CSS and its relatives", () => {
    expect(tab("css", "a { m10| }")).toBe("a { margin: 10px; }");
    expect(tab("css", "a {\n  m10|\n  color: red;\n}")).toBe("a {\n  margin: 10px;\n  color: red;\n}");
    expect(tab("scss", "a {\n  b { dib| }\n}")).toBe("a {\n  b { display: inline-block; }\n}");
    expect(tab("less", "a { bg#f| }")).toBe("a { background: #fff; }");
    expect(tab("sass", "a\n  m10|")).toBe("a\n  margin: 10px");
    expect(tab("html", "<style>a { m10| }</style>")).toBe("<style>a { margin: 10px; }</style>");
  });
});

describe("Emmet leaves Tab alone", () => {
  it("in text and code around HTML", () => {
    for (const t of ["<p>What is the time|</p>", "<p>hello|</p>", "<p>The end.|</p>", "<p>Hello!|</p>", "<div cla|>", "<a href='p.x|'>", "<!-- p.a| -->", "<script>a.b|</script>", "<p>{{ a.b| }}</p>", "<style>a|</style>", "<p>a |</p>", "|"])
      expect([t, tab("html", t)]).toEqual([t, null]);
  });
  it("in code around JSX", () => {
    for (const t of ["const n = a*3|", "a.length|", "f(a.b|)", "return a.b|", "const x = (a.b|)", "const a = <div>{a.b|}</div>;", 'const a = <b c="p.x|"/>;', "const a = <p.a|", "// p.a|", "`p.a|`", "const a = <div>Done.|</div>;"])
      expect([t, tab("typescriptreact", t)]).toEqual([t, null]);
  });
  it("in CSS selectors, values and comments", () => {
    for (const t of ["m10|", "a:hov| {}", "a { color: re| }", "/* a { m10| } */", "@media (min|) {}", "a { zzq| }", "a { b m10| }"]) expect([t, tab("css", t)]).toEqual([t, null]);
  });
  it("with something selected, and in other languages", () => {
    const state = EditorState.create({ doc: "p.a", selection: { anchor: 0, head: 3 }, extensions: [html()] });
    expect(abbreviationAt(state, "html", emmet)).toBeNull();
    expect(["python", "typescript", "markdown", "json"].map(syntaxOf)).toEqual([null, null, null, null]);
  });
});

it("Emmet expands before the editor has caught up with your typing", () => {
  // The editor stops parsing after 20 ms. With a clock that leaps, that's at once.
  let now = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
  const state = EditorState.create({ doc: "a { m10 }", selection: { anchor: 7 }, extensions: [css()] });
  clock.mockRestore();
  expect(syntaxTree(state).length).toBeLessThan(7);
  expect(abbreviationAt(state, syntaxOf("css")!, emmet)?.template).toContain("margin: 10px");
});
