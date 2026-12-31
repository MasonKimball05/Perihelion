import { describe, expect, it } from "vitest";
import { asProjectWants, globMatches, parseEditorConfig, styleFor } from "./editorconfig";
import { ownIndent } from "./indent";

describe(".editorconfig", () => {
  it("matches names, folders, sets and ranges", () => {
    const yes: [string, string][] = [
      ["*", "a.py"], ["*", "src/deep/a.py"], ["*.js", "src/a.js"], ["*.{js,ts}", "a.ts"], ["*.{js,{ts,tsx}}", "a.tsx"], ["{package.json,*.yml}", "x/package.json"],
      ["Makefile", "sub/Makefile"], ["/*.md", "a.md"], ["lib/**.js", "lib/a/b.js"], ["src/*.c", "src/a.c"], ["**/x.c", "x.c"], ["file{1..3}.txt", "file2.txt"], ["[ab].c", "b.c"], ["[!ab].c", "c.c"], ["{one}.c", "{one}.c"], ["a?.c", "ab.c"],
    ];
    const no: [string, string][] = [["*.js", "a.jsx"], ["/*.md", "docs/a.md"], ["src/*.c", "src/a/b.c"], ["src/*.c", "lib/src/a.c"], ["file{1..3}.txt", "file4.txt"], ["[!ab].c", "a.c"], ["*.{js,ts}", "a.py"], ["{a", "a"]];
    for (const [g, p] of yes) expect(globMatches(g, p), `${g} covers ${p}`).toBe(true);
    for (const [g, p] of no) expect(globMatches(g, p), `${g} doesn't cover ${p}`).toBe(false);
  });

  it("reads what the nearest file and the last section say", () => {
    const top = parseEditorConfig("root = true\n\n[*]\nindent_style = space\nindent_size = 2 ; two\ninsert_final_newline = true\nend_of_line = crlf\n[*.md]\ntrim_trailing_whitespace = false\n[Makefile]\nindent_style = tab\n", "/w");
    const sub = parseEditorConfig("[*.py]\nINDENT_SIZE = 4\n", "/w/api");
    expect(top.root).toBe(true);
    expect(styleFor([sub, top], "/w/api/a.py")).toEqual({ insertSpaces: true, tabSize: 4, insertFinalNewline: true, lineEnding: "\r\n" });
    expect(styleFor([top], "/w/a.md")).toEqual({ insertSpaces: true, tabSize: 2, trimTrailingWhitespace: false, insertFinalNewline: true, lineEnding: "\r\n" });
    expect(styleFor([top], "/w/Makefile").insertSpaces).toBe(false);
    expect(styleFor([parseEditorConfig("[*]\nindent_style=tab\nindent_size=tab\ntab_width=8", "/w")], "/w/a.c")).toEqual({ insertSpaces: false, tabSize: 8 });
    expect(styleFor([parseEditorConfig("[*]\nindent_size = unset\nnonsense", "/w")], "/w/a.c")).toEqual({});
  });
});

describe("saving", () => {
  it("does what the project says before what you do", () => {
    expect(asProjectWants("a  \nb", {}, true)).toBe("a\nb");
    expect(asProjectWants("a  \nb", { trimTrailingWhitespace: false, insertFinalNewline: true }, true)).toBe("a  \nb\n");
    expect(asProjectWants("a \n", { trimTrailingWhitespace: true, insertFinalNewline: true }, false)).toBe("a\n");
    expect(asProjectWants("", { insertFinalNewline: true }, true)).toBe("");
  });
});

describe("a file's own indentation", () => {
  const of = (text: string) => {
    const lines = text.split("\n");
    return ownIndent((n) => lines[n - 1], lines.length, 4);
  };
  it("is tabs, spaces of some width, or nothing to go by", () => {
    expect(of("a:\n  b\n  c:\n    d")).toEqual({ insertSpaces: true, tabSize: 2 });
    expect(of("f() {\n\tx\n\tif y {\n\t\tz")).toEqual({ insertSpaces: false });
    expect(of("one\ntwo")).toBeNull();
    expect(of("/**\n * a comment\n * goes on\n */\nx")).toBeNull();
  });
});
