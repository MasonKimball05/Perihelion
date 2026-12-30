import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { languageFor } from "./languages";
import { cardFooter, describeDeclaration, docCommentAbove, localSymbolAt, pickDeclaration, workspaceDeclarationQuery, worthShowing } from "./localHover";

/** Hover at the `n`th (0-based) occurrence of `word` in a file of the given type. */
function hover(path: string, text: string, word: string, n = 0) {
  const state = EditorState.create({ doc: text, extensions: languageFor(path).support() });
  let at = -1;
  for (let i = 0; i <= n; i++) at = text.indexOf(word, at + 1);
  return localSymbolAt(state, at + 1);
}

const swift = `import Foundation

struct Launcher {
    /// How many results to show.
    /// Keep it small: the list doesn't scroll.
    let maxResults = 20
    var query: String = "maxResults"

    @MainActor static func has(lemma: String, partOfSpeech: PartOfSpeech, context: ModelContext) -> Bool {
        let pos = partOfSpeech.rawValue
        // maxResults caps the list
        return lemma.count + maxResults > 0
    }

    func search(
        _ text: String,
        limit: Int = 10
    ) -> [String] {
        for word in text.split(separator: " ") {
            print(word)
        }
        return []
    }
}

enum Speech {
    case noun, verb
    case adjective
}`;

describe("localSymbolAt", () => {
  it("shows a property's declaration, doc comment and uses", () => {
    const s = hover("a.swift", swift, "maxResults", 3)!;
    expect(s.declaration).toMatchObject({ code: "let maxResults = 20", docs: "How many results to show.\nKeep it small: the list doesn't scroll.", line: 6, col: 9, here: false, kind: "declaration" });
    expect(s.uses).toBe(4); // two real uses plus the string and the comment, counted as text
  });

  it("shows a parameter as name: Type, with its function", () => {
    const d = hover("a.swift", swift, "partOfSpeech", 1)!.declaration!;
    expect(d).toMatchObject({ code: "partOfSpeech: PartOfSpeech", context: "Parameter of has(…)", line: 9, kind: "parameter" });
    expect(hover("a.swift", swift, "limit")!.declaration).toMatchObject({ code: "limit: Int = 10", context: "Parameter of search(…)" });
  });

  it("shows a signature that runs over several lines, without the body", () => {
    expect(hover("a.swift", swift, "search")!.declaration!.code).toBe("func search(\n    _ text: String,\n    limit: Int = 10\n) -> [String]");
  });

  it("knows loop variables and enum cases", () => {
    expect(hover("a.swift", swift, "word", 1)!.declaration).toMatchObject({ context: "Loop variable", line: 19 });
    expect(hover("a.swift", swift, "verb")!.declaration).toMatchObject({ code: "case noun, verb", context: "Enum case", here: true });
  });

  it("ignores keywords, strings, comments and literals", () => {
    expect(hover("a.swift", swift, "struct")).toBeNull();
    expect(hover("a.swift", swift, "maxResults", 1)).toBeNull(); // inside "maxResults"
    expect(hover("a.swift", swift, "maxResults", 2)).toBeNull(); // in the comment
    expect(hover("a.swift", "let a = nil\nlet b = nil", "nil", 1)).toBeNull();
  });

  it("leaves a type declared elsewhere for the project search", () => {
    const s = hover("a.swift", swift, "PartOfSpeech")!;
    expect(s.declaration).toBeNull();
    expect(worthShowing(s)).toBe(false); // used once: only worth a card if the search finds it
  });

  it("works in Ruby, Lua, shell, TOML and Python", () => {
    const rb = "class Tracker\n  # The sum of every item.\n  def total\n    @items.sum\n  end\nend\nputs Tracker.new.total";
    expect(hover("a.rb", rb, "total", 1)!.declaration).toMatchObject({ code: "def total", docs: "The sum of every item." });
    const lua = "-- Pixels per second.\nlocal speed = 10\nfunction move(dt)\n  return speed * dt\nend";
    expect(hover("a.lua", lua, "speed", 1)!.declaration).toMatchObject({ line: 2, docs: "Pixels per second." });
    expect(hover("a.lua", lua, "dt", 1)!.declaration).toMatchObject({ context: "Parameter of move(…)" });
    const sh = 'ROOT=/tmp\nbuild() {\n  cd "$ROOT"\n}\nbuild';
    expect(hover("a.sh", sh, "build", 1)!.declaration!.code).toBe("build()");
    expect(hover("Cargo.toml", '[package]\nname = "perihelion"\nedition = "2021"', "edition")!.declaration!.here).toBe(true);
    const py = "x = 1\ndef f():\n    x = 2\n    return x\n";
    expect(hover("a.py", py, "x", 2)!.declaration!.line).toBe(3);
  });
});

describe("docCommentAbove", () => {
  const at = (src: string) => (n: number) => src.split("\n")[n - 1];
  it("reads /** */ blocks, skips attributes, and stops at a blank line", () => {
    const src = "// unrelated\n\n/**\n * Adds two numbers.\n * Both must be finite.\n */\n@inlinable\nfunc add() {}";
    expect(docCommentAbove(at(src), 8)).toBe("Adds two numbers.\nBoth must be finite.");
    expect(docCommentAbove(at("// old\n\nfunc f() {}"), 3)).toBe("");
  });
});

describe("declarations in other files", () => {
  it("searches for explicit declarations only", () => {
    expect(workspaceDeclarationQuery("PartOfSpeech")).toContain("enum");
    expect(workspaceDeclarationQuery("PartOfSpeech")).not.toContain("extension");
    expect(workspaceDeclarationQuery("$x")).toBeNull();
  });

  it("prefers the same language and the nearest folder, never a comment or this file", () => {
    const hits = [
      { path: "docs/notes.md", line: 3, text: "enum PartOfSpeech is in WortCore" },
      { path: "Sources/WortCore/Word.swift", line: 12, text: "public enum PartOfSpeech: String, Codable {" },
      { path: "Tools/old/Word.swift", line: 2, text: "enum PartOfSpeech {" },
      { path: "Sources/WortApp/Store.swift", line: 40, text: "enum PartOfSpeech {}" },
      { path: "Sources/WortCore/Gone.swift", line: 1, text: "// enum PartOfSpeech" },
    ];
    expect(pickDeclaration(hits, "Sources/WortApp/Store.swift")?.path).toBe("Sources/WortCore/Word.swift");
  });

  it("describes a declaration read from another file", () => {
    const lines = ["import Foundation", "", "/// A word's grammatical role.", "public enum PartOfSpeech: String, Codable {", "    case noun", "}"];
    expect(describeDeclaration((n) => lines[n - 1], lines.length, 4, "PartOfSpeech", "declaration")).toMatchObject({
      code: "public enum PartOfSpeech: String, Codable",
      docs: "A word's grammatical role.",
      col: 13,
    });
  });
});

describe("cardFooter", () => {
  const base = { name: "x", from: 0, to: 1, uses: 3 };
  const decl = { code: "let x = 1", docs: "", context: "", kind: "declaration" as const, line: 4, col: 5, here: false };
  it("links to a line here, or to another file", () => {
    expect(cardFooter({ ...base, declaration: decl })).toEqual({ prefix: "Declared on ", link: "line 4", suffix: " · 3 uses in this file" });
    expect(cardFooter({ ...base, declaration: { ...decl, path: "Sources/WortCore/Word.swift" } }).link).toBe("Sources/WortCore/Word.swift:4");
    expect(cardFooter({ ...base, declaration: { ...decl, here: true, context: "Enum case" } })).toEqual({ prefix: "Enum case · Declared here · ", link: null, suffix: "3 uses in this file" });
  });
});
