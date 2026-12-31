// Tests for the comment-preserving settings.json editor (jsonc.ts) that the
// Settings screen writes through. Run with `npm run test:ui`.

import { describe, expect, it } from "vitest";
import { formatJson, hasJsoncValue, setJsoncValue } from "./jsonc";
import { parseSettings, setSettingInText, stripJsonc, SETTINGS_TEMPLATE } from "./settings";

const parse = (t: string) => JSON.parse(stripJsonc(t));

const MINE = `// My Perihelion settings
{
  // Big text for the projector
  "fontSize": 16, // was 13
  "theme": "Nord",
  /* keys I actually use */
  "keybindings": {
    "terminal.toggle": "Mod-j", // like VS Code
    "palette.files": "Mod-p"
  },
  "languageServers": {
    "ruff": null
  },
  "rulers": [80, 100],
}
`;

describe("setJsoncValue: replacing", () => {
  it("replaces nested values in place and keeps every comment", () => {
    const out = setSettingInText(MINE, ["keybindings", "terminal.toggle"], "Mod-Shift-j");
    expect(out).toBe(MINE.replace('"Mod-j", // like', '"Mod-Shift-j", // like'));
  });

  it("replaces arrays and objects with one-line JSON", () => {
    let out = setSettingInText(MINE, "rulers", [72]);
    expect(out).toContain('"rulers": [72],');
    out = setSettingInText(out, ["languageServers", "ruff"], { command: "ruff", args: ["server"] });
    expect(out).toContain('"ruff": { "command": "ruff", "args": ["server"] }');
    expect(parse(out).languageServers.ruff.args).toEqual(["server"]);
    expect(out).toContain("// Big text for the projector");
  });

  it("only touches the last copy of a duplicated key (the one JSON.parse uses)", () => {
    const t = `{\n  "tabSize": 2,\n  "tabSize": 8\n}`;
    expect(setSettingInText(t, "tabSize", 4)).toBe(`{\n  "tabSize": 2,\n  "tabSize": 4\n}`);
  });

  it("ignores keys inside comments and strings", () => {
    const t = `{\n  // "fontSize": 99,\n  "theme": "a \\"fontSize\\": 1 // b",\n  "fontSize": 12\n}`;
    const out = setSettingInText(t, "fontSize", 14);
    expect(out).toContain('// "fontSize": 99,');
    expect(out).toContain('"theme": "a \\"fontSize\\": 1 // b"');
    expect(parse(out).fontSize).toBe(14);
  });
});

describe("setJsoncValue: adding", () => {
  it("adds a key to an existing nested object, after its last member, keeping that member's comment", () => {
    const out = setSettingInText(MINE, ["keybindings", "tab.close"], "");
    expect(out).toContain(`    "palette.files": "Mod-p",\n    "tab.close": ""\n  },`);
    expect(parse(out).keybindings).toEqual({ "terminal.toggle": "Mod-j", "palette.files": "Mod-p", "tab.close": "" });
  });

  it("adds after a member with a trailing comment, putting the comma before the comment", () => {
    const t = `{\n  "a": 1 // one\n}`;
    expect(setSettingInText(t, "b", 2)).toBe(`{\n  "a": 1, // one\n  "b": 2\n}`);
  });

  it("adds after a trailing comma without doubling it", () => {
    const out = setSettingInText(MINE, "wordWrap", true);
    expect(out).toContain(`  "rulers": [80, 100],\n  "wordWrap": true\n}`);
    expect(parseSettings(out).wordWrap).toBe(true);
  });

  it("creates missing parent objects", () => {
    const out = setSettingInText(MINE, ["terminal", "fontSize"], 15);
    expect(out).toContain('"terminal": { "fontSize": 15 }');
    expect(parseSettings(out).terminal).toEqual({ fontSize: 15, shell: "", marks: true }); // deep-merged with defaults
  });

  it("turns a language server off with null, in the template, keeping the examples", () => {
    const out = setSettingInText(SETTINGS_TEMPLATE, ["languageServers", "ruff"], null);
    expect(parseSettings(out).languageServers.ruff).toBeNull();
    expect(parseSettings(out).languageServers.python).toBeTruthy();
    expect(out).toContain('  "languageServers": { "ruff": null }\n');
    expect(out).toContain('// "languageServers": { "ruff": null }   // turn off');
    expect(out.split("\n").length).toBe(SETTINGS_TEMPLATE.split("\n").length + 1);
  });

  it("adds keybindings whose ids contain dots without splitting them", () => {
    let out = setSettingInText("{}", ["keybindings", "palette.files"], "Mod-t");
    expect(out).toBe('{ "keybindings": { "palette.files": "Mod-t" } }');
    out = setSettingInText(out, ["keybindings", "view.search"], "Mod-Shift-k Mod-s");
    expect(parse(out).keybindings).toEqual({ "palette.files": "Mod-t", "view.search": "Mod-Shift-k Mod-s" });
  });

  it("adds to an empty multi-line object and to an empty inline one", () => {
    expect(setSettingInText(`{\n  "keybindings": {}\n}`, ["keybindings", "x"], "F5")).toBe(`{\n  "keybindings": { "x": "F5" }\n}`);
    expect(setSettingInText(`{\n}`, "a", 1)).toBe(`{\n  "a": 1\n}`);
  });

  it("adds when the closing brace shares the last member's line", () => {
    const t = `{\n  "a": 1 }`;
    expect(parse(setSettingInText(t, "b", 2))).toEqual({ a: 1, b: 2 });
  });

  it("replaces a null or scalar parent with an object", () => {
    const t = `{ "languageServers": { "ruff": null } }`;
    const out = setSettingInText(t, ["languageServers", "ruff", "command"], "ruff");
    expect(parse(out).languageServers.ruff).toEqual({ command: "ruff" });
  });

  it("keeps tab indentation", () => {
    const t = `{\n\t"a": 1\n}`;
    expect(setSettingInText(t, "b", 2)).toBe(`{\n\t"a": 1,\n\t"b": 2\n}`);
  });
});

describe("setJsoncValue: removing (reset to default)", () => {
  it("removes a middle member with its line and its comment", () => {
    const out = setSettingInText(MINE, "fontSize", undefined);
    expect(out).not.toContain("fontSize");
    expect(out).not.toContain("// was 13");
    expect(out).toContain("// Big text for the projector"); // a comment on its own line stays
    expect(parse(out).theme).toBe("Nord");
  });

  it("removes the last member and the comma before it", () => {
    const t = `{\n  "a": 1, // keep\n  "b": 2\n}`;
    expect(setSettingInText(t, "b", undefined)).toBe(`{\n  "a": 1 // keep\n}`);
  });

  it("removes a nested key, and its parent once that's empty", () => {
    let out = setSettingInText(MINE, ["languageServers", "ruff"], undefined);
    expect(out).not.toContain("languageServers");
    expect(out).toContain('  },\n  "rulers": [80, 100],');
    out = setSettingInText(out, ["keybindings", "palette.files"], undefined);
    expect(out).toContain(`"terminal.toggle": "Mod-j" // like VS Code\n  },`);
    expect(parse(out).keybindings).toEqual({ "terminal.toggle": "Mod-j" });
    // A parent holding a comment is the user's; it stays even when empty.
    const kept = setSettingInText(`{\n  "keybindings": {\n    // mine\n    "x": "F1"\n  }\n}`, ["keybindings", "x"], undefined);
    expect(kept).toBe(`{\n  "keybindings": {\n    // mine\n  }\n}`);
  });

  it("removes from one-line objects", () => {
    expect(setSettingInText(`{ "a": 1, "b": 2 }`, "b", undefined)).toBe(`{ "a": 1 }`);
    expect(setSettingInText(`{ "a": 1, "b": 2 }`, "a", undefined)).toBe(`{ "b": 2 }`);
    expect(setSettingInText(`{ "a": 1 }`, "a", undefined)).toBe(`{}`);
  });

  it("removes every duplicate and is a no-op for missing keys", () => {
    expect(parse(setSettingInText(`{\n  "a": 1,\n  "a": 2,\n  "b": 3\n}`, "a", undefined))).toEqual({ b: 3 });
    expect(setSettingInText(MINE, "nope", undefined)).toBe(MINE);
    expect(setSettingInText(MINE, ["keybindings", "nope"], undefined)).toBe(MINE);
    expect(setSettingInText(MINE, ["theme", "deeper"], undefined)).toBe(MINE);
  });

  it("round-trips: set then reset gives back the original text", () => {
    for (const [path, v] of [
      [["fontSize"], 20],
      [["keybindings", "file.save"], "Mod-Alt-s"],
      [["languageServers", "gopls"], null],
      [["disabledModules"], ["repos"]],
      [["terminal", "fontSize"], 11],
    ] as [string[], unknown][]) {
      const t = setSettingInText(MINE, path, v);
      expect(hasJsoncValue(t, path)).toBe(true);
      // Removing a key we added never leaves a stray comma behind.
      expect(stripJsonc(setSettingInText(t, path, undefined)).replace(/\s/g, "")).toBe(stripJsonc(setSettingInText(MINE, path, undefined)).replace(/\s/g, ""));
    }
    // Byte for byte, except that the trailing comma the new last key took over goes with it.
    expect(setSettingInText(setSettingInText(MINE, "wordWrap", true), "wordWrap", undefined)).toBe(MINE.replace("[80, 100],", "[80, 100]"));
    expect(setSettingInText(setSettingInText(MINE, ["keybindings", "x"], "F1"), ["keybindings", "x"], undefined)).toBe(MINE);
  });
});

describe("setJsoncValue: errors and helpers", () => {
  it("refuses to edit broken JSON rather than making it worse", () => {
    expect(() => setJsoncValue(`{ "a": 1 "b": 2 }`, ["a"], 3)).toThrow(/line 1/);
    expect(() => setJsoncValue(`{\n  "a": tru\n}`, ["a"], 3)).toThrow(/line 2/);
    expect(() => setJsoncValue(`{ "a": "x`, ["a"], 3)).toThrow(/unterminated/);
  });

  it("checks whether a path is set", () => {
    expect(hasJsoncValue(MINE, ["keybindings", "palette.files"])).toBe(true);
    expect(hasJsoncValue(MINE, ["languageServers", "ruff"])).toBe(true);
    expect(hasJsoncValue(MINE, ["wordWrap"])).toBe(false);
    expect(hasJsoncValue(SETTINGS_TEMPLATE, ["theme"])).toBe(false);
  });

  it("formats values on one line", () => {
    expect(formatJson([80, 100])).toBe("[80, 100]");
    expect(formatJson({ a: "b", c: [1], d: undefined })).toBe('{ "a": "b", "c": [1] }');
    expect(formatJson({})).toBe("{}");
    expect(formatJson(null)).toBe("null");
  });
});
