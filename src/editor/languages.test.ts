import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import { languageFor, PLAIN } from "./languages";

/** The highlight classes a language gives a snippet ("tok-keyword", "tok-string"…). */
function classesFor(path: string, text: string): Set<string> {
  const state = EditorState.create({ doc: text, extensions: languageFor(path).support() });
  const tree = ensureSyntaxTree(state, state.doc.length, 5000);
  const found = new Set<string>();
  if (tree) highlightTree(tree, classHighlighter, (_from, _to, cls) => cls.split(" ").forEach((c) => found.add(c)));
  return found;
}

describe("languageFor", () => {
  it("picks languages by extension, name and pattern", () => {
    const cases: [string, string][] = [
      ["/p/App.swift", "swift"],
      ["/p/Gemfile", "ruby"],
      ["/p/app/models/user.rb", "ruby"],
      ["/p/build.gradle.kts", "kotlin"],
      ["/p/Program.cs", "csharp"],
      ["/p/Cargo.toml", "toml"],
      ["/p/Dockerfile", "dockerfile"],
      ["/p/Dockerfile.dev", "dockerfile"],
      ["/p/.env.local", "properties"],
      ["/p/startup.S", "asm"],
      ["/p/player.gd", "gdscript"],
      ["/p/Info.plist", "xml"],
      ["/p/run.sh", "shellscript"],
      ["/p/templates/base.html", "html"],
    ];
    for (const [path, id] of cases) expect(languageFor(path).id, path).toBe(id);
    expect(languageFor("/p/notes.txt")).toBe(PLAIN);
  });

  it("highlights keywords, strings and comments in the new languages", () => {
    const samples: [string, string][] = [
      ["a.swift", 'import SwiftUI\n// hi\nstruct A: View { let s = "x"; func f() -> Int { return 1 } }'],
      ["a.rb", 'class A\n  # hi\n  def f = "x"\nend'],
      ["a.kt", 'fun main() { val s = "x" } // hi'],
      ["a.cs", 'public class A { string s = "x"; } // hi'],
      ["Dockerfile", '# hi\nFROM node:20\nRUN echo "x"'],
      ["a.sh", '# hi\nif [ -n "$X" ]; then echo "x"; fi'],
      ["a.lua", '-- hi\nlocal s = "x"\nfunction f() return 1 end'],
    ];
    for (const [path, text] of samples) {
      const cls = classesFor(path, text);
      expect(cls.has("tok-keyword"), `${path} keywords: ${[...cls]}`).toBe(true);
      expect(cls.has("tok-string"), `${path} strings: ${[...cls]}`).toBe(true);
      expect(cls.has("tok-comment"), `${path} comments: ${[...cls]}`).toBe(true);
    }
  });

  it("colours TOML keys and sections (it has no keywords)", () => {
    const cls = classesFor("a.toml", '# hi\n[package]\nname = "x"');
    for (const c of ["tok-comment", "tok-string", "tok-propertyName"]) expect(cls.has(c), c).toBe(true);
  });

  it("builds every language without throwing", () => {
    const exts = "py gd ts tsx js jsx rs go json md html vue erb xml css scss sass less php java c cpp m mm swift kt cs scala dart rb cr lua pl r jl hs elm erl clj ml fs lisp scm rkt d pas f90 v vhd s glsl matlab groovy ps1 proto tex cmake diff sql yml toml ini sh".split(" ");
    for (const ext of exts) {
      const lang = languageFor(`/p/file.${ext}`);
      expect(lang, ext).not.toBe(PLAIN);
      expect(() => classesFor(`/p/file.${ext}`, "x = 1 // a\n# b\n\"s\"")).not.toThrow();
    }
  });
});
