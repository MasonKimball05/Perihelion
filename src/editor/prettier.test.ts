import { describe, expect, it } from "vitest";
import { findConfig, formatText, fromEditorConfig, minimalChange, parseConfig, parseFlatYaml, prettierParser } from "./prettier";

describe("prettierParser", () => {
  it("maps languages to parsers, and npm's own files to json-stringify", () => {
    expect(prettierParser("typescriptreact", "/p/App.tsx")).toBe("typescript");
    expect(prettierParser("json", "/p/package.json")).toBe("json-stringify");
    expect(prettierParser("json", "/p/tsconfig.json")).toBe("json");
    expect(prettierParser("python", "/p/a.py")).toBeNull();
  });
});

describe("Prettier config", () => {
  it("reads JSON, YAML and package.json configs", () => {
    expect(parseConfig(".prettierrc", '{ "semi": false, "printWidth": 100 }')).toEqual({ semi: false, printWidth: 100 });
    expect(parseConfig(".prettierrc", "semi: false\nsingleQuote: true # house style\ntabWidth: 4\n")).toEqual({ semi: false, singleQuote: true, tabWidth: 4 });
    expect(parseConfig("package.json", '{ "name": "x", "prettier": { "semi": false } }')).toEqual({ semi: false });
    expect(parseConfig("package.json", '{ "name": "x" }')).toBeNull();
    expect(parseFlatYaml('trailingComma: "all"')).toEqual({ trailingComma: "all" });
  });

  it("finds the nearest config up to the workspace root, and notes a JS config it won't run", async () => {
    const tree: Record<string, string[]> = {
      "/w": ["package.json", "prettier.config.js"],
      "/w/web": [".prettierrc"],
      "/w/web/src": ["App.tsx"],
      "/w/api": ["main.ts"],
    };
    const files: Record<string, string> = { "/w/web/.prettierrc": '{"semi": false}', "/w/package.json": '{"name": "w"}' };
    const names = async (d: string) => tree[d] ?? [];
    const read = async (p: string) => files[p];
    expect(await findConfig("/w/web/src/App.tsx", "/w", names, read)).toEqual({ options: { semi: false }, source: "/w/web/.prettierrc", skipped: undefined });
    expect(await findConfig("/w/api/main.ts", "/w", names, read)).toEqual({ options: {}, source: "", skipped: "/w/prettier.config.js" });
  });
});

describe("minimalChange", () => {
  it("replaces only the part that differs", () => {
    expect(minimalChange("let a=1;\nlet b=2;", "let a=1;\nlet b = 2;")).toEqual({ from: 14, to: 15, insert: " = " });
    expect(minimalChange("same", "same")).toBeNull();
  });
});

describe("formatText (real Prettier)", () => {
  it("formats TypeScript and keeps the cursor on the same token", async () => {
    const src = "const   x:number=[1,2,3].map(n=>n*2)[0]\n";
    const cursor = src.indexOf("map");
    const res = await formatText(src, "/p/a.ts", "typescript", {}, cursor);
    expect(res.formatted).toBe("const x: number = [1, 2, 3].map((n) => n * 2)[0];\n");
    expect(res.formatted.slice(res.cursorOffset, res.cursorOffset + 3)).toBe("map");
  });

  it("applies the project's options", async () => {
    const res = await formatText('const s = "x";\n', "/p/a.js", "babel", { semi: false, singleQuote: true }, 0);
    expect(res.formatted).toBe("const s = 'x'\n");
  });

  it("formats CSS, JSON, Markdown, YAML and HTML", async () => {
    expect((await formatText("a{color:red}", "/p/a.css", "css", {}, 0)).formatted).toBe("a {\n  color: red;\n}\n");
    expect((await formatText('{"a":1,"b":[1,2]}', "/p/a.json", "json", {}, 0)).formatted).toBe('{ "a": 1, "b": [1, 2] }\n');
    expect((await formatText("#  Title\n*  item", "/p/a.md", "markdown", {}, 0)).formatted).toBe("# Title\n\n- item\n");
    expect((await formatText("a:   1\nb:\n    - x", "/p/a.yml", "yaml", {}, 0)).formatted).toBe("a: 1\nb:\n  - x\n");
    expect((await formatText("<div><p>hi</p></div>", "/p/a.html", "html", {}, 0)).formatted).toBe("<div><p>hi</p></div>\n");
  });

  it("rejects code with a syntax error, saying where", async () => {
    await expect(formatText("const = ;", "/p/a.ts", "typescript", {}, 0)).rejects.toThrow(/\(1:/);
  });
});

describe("an .editorconfig", () => {
  it("sets the width and tabs", async () => {
    expect(fromEditorConfig({})).toEqual({});
    const at = async (style: Parameters<typeof fromEditorConfig>[0]) => (await formatText("if (a) {b()}", "/w/a.js", "babel", fromEditorConfig(style), 0)).formatted;
    expect(await at({ insertSpaces: true, tabSize: 4 })).toBe("if (a) {\n    b();\n}\n");
    expect(await at({ insertSpaces: false })).toBe("if (a) {\n\tb();\n}\n");
  });
});
