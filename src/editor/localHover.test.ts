import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { languageFor } from "./languages";
import { localSymbolAt, localSymbolMarkdown } from "./localHover";

/** Hover at the `n`th (0-based) occurrence of `word` in a file of the given type. */
function hover(path: string, text: string, word: string, n = 0) {
  const state = EditorState.create({ doc: text, extensions: languageFor(path).support() });
  let at = -1;
  for (let i = 0; i <= n; i++) at = text.indexOf(word, at + 1);
  return localSymbolAt(state, at + 1);
}

const swift = `import Foundation

struct Launcher {
    let maxResults = 20
    var query: String = "maxResults"

    func search(_ text: String, limit: Int) -> [String] {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        // maxResults caps the list
        return Array(trimmed.prefix(limit + maxResults))
    }
}`;

describe("localSymbolAt", () => {
  it("finds a Swift property's declaration from a use", () => {
    const s = hover("a.swift", swift, "maxResults", 3);
    expect(s?.declaration).toEqual({ text: "let maxResults = 20", line: 4, here: false });
    // Two real uses plus the mentions in a string and a comment (counted as text).
    expect(s?.uses).toBe(4);
  });

  it("finds a parameter and a local", () => {
    expect(hover("a.swift", swift, "limit", 1)?.declaration?.line).toBe(7);
    expect(hover("a.swift", swift, "trimmed", 1)?.declaration?.text).toBe("let trimmed = text.trimmingCharacters(in: .whitespaces)");
  });

  it("says when you're on the declaration", () => {
    expect(hover("a.swift", swift, "trimmed", 0)?.declaration?.here).toBe(true);
  });

  it("ignores keywords, strings and comments", () => {
    expect(hover("a.swift", swift, "struct")).toBeNull();
    expect(hover("a.swift", swift, "maxResults", 1)).toBeNull(); // inside "maxResults"
    expect(hover("a.swift", swift, "maxResults", 2)).toBeNull(); // in the comment
  });

  it("works in Ruby, Lua, shell and TOML", () => {
    const rb = "class Tracker\n  def total\n    @items.sum\n  end\nend\nputs Tracker.new.total";
    expect(hover("a.rb", rb, "total", 1)?.declaration?.text).toBe("def total");
    const lua = "local speed = 10\nfunction move(dt)\n  return speed * dt\nend";
    expect(hover("a.lua", lua, "speed", 1)?.declaration?.line).toBe(1);
    const sh = 'ROOT=/tmp\nbuild() {\n  cd "$ROOT"\n}\nbuild';
    expect(hover("a.sh", sh, "build", 1)?.declaration?.text).toBe("build() {");
    const toml = '[package]\nname = "loom"\nedition = "2021"';
    expect(hover("Cargo.toml", toml, "edition")?.declaration?.here).toBe(true);
  });

  it("picks the nearest declaration above the hover", () => {
    const py = "x = 1\ndef f():\n    x = 2\n    return x\n";
    expect(hover("a.py", py, "x", 2)?.declaration?.line).toBe(3);
  });

  it("ignores literals like nil and true", () => {
    const src = "let a = nil\nlet b = nil\nlet c = true\nlet d = true";
    expect(hover("a.swift", src, "nil", 1)).toBeNull();
    expect(hover("a.swift", src, "true", 1)).toBeNull();
  });

  it("stays quiet for a word used once with no declaration", () => {
    expect(hover("a.rb", "puts hello_world", "hello_world")).toBeNull();
  });
});

describe("localSymbolMarkdown", () => {
  it("shows the declaring line and the count", () => {
    const md = localSymbolMarkdown({ name: "x", from: 0, to: 1, declaration: { text: "let x = 1", line: 4, here: false }, uses: 3 }, "swift");
    expect(md).toBe("```swift\nlet x = 1\n```\n\nDeclared on line 4 · 3 uses in this file");
  });
});
