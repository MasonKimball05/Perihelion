import { describe, expect, it } from "vitest";
import icons from "virtual:file-icons";
import { fileIconFor, folderIconFor, iconUrl } from "./fileIconFor";
import languages from "../editor/languages.ts?raw";

describe("file icons", () => {
  it("gives languages their own logos", () => {
    const want = { "views.py": "python", "a.js": "javascript", "App.TSX": "react_ts", "main.rs": "rust", "main.go": "go", "Main.java": "java", "x.rb": "ruby", "x.swift": "swift", "x.c": "c", "x.cpp": "cpp", "x.kt": "kotlin", "x.php": "php", "x.lua": "lua", "x.cs": "csharp", "x.m": "objective-c", "x.mm": "objective-cpp" };
    for (const [name, icon] of Object.entries(want)) expect(fileIconFor(`/w/${name}`), name).toBe(icon);
  });

  it("goes by the whole name, then the longest extension", () => {
    expect(fileIconFor("/w/Dockerfile")).toBe("docker");
    expect(fileIconFor("/w/package.json")).toBe("nodejs");
    expect(fileIconFor("/w/a.test.ts")).toBe("test-ts");
    expect(fileIconFor("/w/types.d.ts")).toBe("typescript-def");
    expect(fileIconFor("/w/noext")).toBe(icons.file);
    expect(fileIconFor("/w/constructor")).toBe(icons.file);
  });

  it("has one for every language Perihelion colours", () => {
    const table = languages.slice(languages.indexOf("const BY_EXT"), languages.indexOf("const BY_NAME"));
    const exts = [...table.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
    expect(exts.length).toBeGreaterThan(90);
    expect(exts.filter((e) => fileIconFor(`/w/x.${e}`) === icons.file)).toEqual([]);
    expect(exts.filter((e) => !icons.svg[fileIconFor(`/w/x.${e}`)] || !icons.svg[fileIconFor(`/w/x.${e}`, true)])).toEqual([]);
    expect(["pl", "v", "el"].map((e) => fileIconFor(`/w/x.${e}`))).toEqual(["perl", "verilog", "lisp"]);
  });

  it("knows folders, open and closed", () => {
    expect(folderIconFor("/w/src", false)).toBe("folder-src");
    expect(folderIconFor("/w/src", true)).toBe("folder-src-open");
    expect(folderIconFor("/w/whatever", true)).toBe(icons.folderOpen);
    expect(iconUrl("python")).toMatch(/^data:image\/svg\+xml,%3Csvg/);
  });
});
