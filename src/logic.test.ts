// Unit tests for the parts of the frontend that are pure logic.
// Run with `npm run test:ui` (Vitest). The Rust side has its own: `npm run test:rust`.

import { afterEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import { CHORD_TIMEOUT_MS, chordStep, isMac, chordTimeout, displayBinding, eventToBinding, isChordPrefix, normalize } from "./keys";
import { installKeyHandler, onChordChange, pendingChord, registerCommand } from "./commands";
import { fileKind } from "./ui/fileKinds";
import { deepMerge, parseSettings, setSettingInText, stripJsonc, DEFAULT_SETTINGS, SETTINGS_TEMPLATE } from "./settings";
import { contrast, mix, THEMES } from "./themes";
import { fuzzyFilter, fuzzyMatch } from "./fuzzy";
import { convertSnippet, fromLsp, pathToUri, toLsp, uriToPath } from "./lsp/positions";
import { LspClient, RpcError } from "./lsp/client";
import { effectiveServers, hasRootMarker, section, serversFor, swiftPackageOwns, type CatalogEntry } from "./lsp/servers";
import { lineStats } from "./modules/scm/DiffTab";
import { currentFileConfig, detect, expand, makeTargets, parseRunFile, runFileTemplate, shellQuote } from "./modules/run/config";
import { findFileLinks } from "./modules/terminal/links";
import { describeSides, parseConflicts, resolveAll, resolution } from "./modules/scm/conflicts";
import { buildThemes } from "./modules/extensions/installed";
import { shortCount } from "./modules/extensions/ExtensionsView";
import { convertVsTheme, joinRelative, loadVsTheme, scopeScore, solid, tokenColor, uniqueName, type VsTheme } from "./modules/extensions/convert";

const key = (k: string, code: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ key: k, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent;

describe("keybindings", () => {
  it("normalizes modifier order, aliases and key case", () => {
    expect(normalize("Shift-Mod-P", true)).toBe("Mod-Shift-p");
    expect(normalize("cmd-shift-p", true)).toBe("Mod-Shift-p");
    expect(normalize("Ctrl-`", true)).toBe("Ctrl-`");
    expect(normalize("Ctrl-s", false)).toBe("Mod-s"); // Ctrl *is* Mod off a Mac
    expect(normalize("F12", true)).toBe("F12");
    expect(normalize("Mod--", true)).toBe("Mod--");
    expect(() => normalize("Hyper-x", true)).toThrow(/Unknown modifier/);
  });

  it("turns key events into the same canonical form", () => {
    expect(eventToBinding(key("P", "KeyP", { metaKey: true, shiftKey: true }), true)).toBe("Mod-Shift-p");
    // Option+P types "π" on a Mac; the physical key still counts.
    expect(eventToBinding(key("π", "KeyP", { altKey: true }), true)).toBe("Alt-p");
    expect(eventToBinding(key("`", "Backquote", { ctrlKey: true }), true)).toBe("Ctrl-`");
    // Shift+` types "~"; the binding should still say the physical key.
    expect(eventToBinding(key("~", "Backquote", { ctrlKey: true, shiftKey: true }), true)).toBe("Ctrl-Shift-`");
    expect(eventToBinding(key("s", "KeyS", { ctrlKey: true }), false)).toBe("Mod-s");
    expect(eventToBinding(key("F12", "F12"), true)).toBe("F12");
    // ⇧ and ⌥ change the character punctuation types; the physical key still counts.
    expect(eventToBinding(key(">", "Period", { metaKey: true, shiftKey: true }), true)).toBe("Mod-Shift-.");
    expect(eventToBinding(key("≥", "Period", { altKey: true, metaKey: true }), true)).toBe("Mod-Alt-.");
    expect(eventToBinding(key("|", "Backslash", { metaKey: true, shiftKey: true }), true)).toBe("Mod-Shift-\\");
    expect(eventToBinding(key(".", "Period", { metaKey: true }), true)).toBe("Mod-.");
  });

  it("displays bindings the platform way", () => {
    expect(displayBinding("Mod-Shift-p", true)).toBe("⌘⇧P");
    expect(displayBinding("Mod-Shift-p", false)).toBe("Ctrl+Shift+P");
    expect(displayBinding("", true)).toBe("");
  });
});

describe("key chords", () => {
  const map = new Map([
    ["Mod-k Mod-t", "theme"],
    ["Mod-k z", "zen"],
    ["Mod-p", "files"],
  ]);

  it("parses and displays chords stroke by stroke", () => {
    expect(normalize("cmd-K   shift-cmd-T", true)).toBe("Mod-k Mod-Shift-t");
    expect(normalize(" Mod-k Mod-t ", true)).toBe("Mod-k Mod-t");
    expect(() => normalize("Mod-k Hyper-t", true)).toThrow(/Unknown modifier "Hyper" in "Mod-k Hyper-t"/);
    expect(displayBinding("Mod-k Mod-t", true)).toBe("⌘K ⌘T");
    expect(displayBinding("Mod-k z", true)).toBe("⌘K Z");
    expect(displayBinding("Mod-k Mod-s", false)).toBe("Ctrl+K Ctrl+S");
  });

  it("waits after the first key, then runs the chord", () => {
    expect(isChordPrefix(map, "Mod-k")).toBe(true);
    expect(isChordPrefix(map, "Mod-p")).toBe(false);
    const first = chordStep(map, null, "Mod-k");
    expect(first).toEqual({ run: [], consume: true, pending: "Mod-k" });
    expect(chordStep(map, first.pending, "Mod-t")).toEqual({ run: ["theme"], consume: true, pending: null });
    expect(chordStep(map, "Mod-k", "z")).toEqual({ run: ["zen"], consume: true, pending: null });
  });

  it("leaves ordinary keys alone and runs single bindings at once", () => {
    expect(chordStep(map, null, "a")).toEqual({ run: [], consume: false, pending: null });
    expect(chordStep(map, null, "Mod-p")).toEqual({ run: ["files"], consume: true, pending: null });
    // Escape with nothing pending belongs to whoever has focus.
    expect(chordStep(map, null, "Escape").consume).toBe(false);
  });

  it("cancels on Escape or a key no chord continues with", () => {
    expect(chordStep(map, "Mod-k", "Escape")).toEqual({ run: [], consume: true, pending: null });
    expect(chordStep(map, "Mod-k", "x")).toEqual({ run: [], consume: true, pending: null, unbound: "Mod-k x" });
    // A bound single key typed second is swallowed too, like VS Code: it was meant as part of the chord.
    expect(chordStep(map, "Mod-k", "Mod-p")).toEqual({ run: [], consume: true, pending: null, unbound: "Mod-k Mod-p" });
  });

  it("still runs a key that is also a chord prefix, when no chord follows", () => {
    const both = new Map([...map, ["Mod-k", "clear"]]);
    expect(chordStep(both, null, "Mod-k").pending).toBe("Mod-k");
    expect(chordTimeout(both, "Mod-k")).toEqual(["clear"]);
    expect(chordTimeout(map, "Mod-k")).toEqual([]);
    // The chord still wins when completed...
    expect(chordStep(both, "Mod-k", "Mod-t").run).toEqual(["theme"]);
    // ...another key runs the prefix's command, then is handled on its own...
    expect(chordStep(both, "Mod-k", "Mod-p")).toEqual({ run: ["clear", "files"], consume: true, pending: null });
    expect(chordStep(both, "Mod-k", "a")).toEqual({ run: ["clear"], consume: false, pending: null });
    // ...and Escape cancels without running it.
    expect(chordStep(both, "Mod-k", "Escape").run).toEqual([]);
  });

  it("supports chords longer than two keys", () => {
    const long = new Map([["Mod-k Mod-k x", "three"]]);
    expect(chordStep(long, "Mod-k", "Mod-k")).toEqual({ run: [], consume: true, pending: "Mod-k Mod-k" });
    expect(chordStep(long, "Mod-k Mod-k", "x").run).toEqual(["three"]);
  });
});

describe("key handler", () => {
  afterEach(() => vi.useRealTimers());

  it("shows a pending chord and gives up after the timeout", async () => {
    vi.useFakeTimers();
    const listeners: ((e: KeyboardEvent) => void)[] = [];
    vi.stubGlobal("window", { addEventListener: (_: string, l: (e: KeyboardEvent) => void) => listeners.push(l) });
    const ran: string[] = [];
    registerCommand({ id: "test.chord", title: "Chord", key: "Mod-k Mod-j", run: () => void ran.push("chord") });
    registerCommand({ id: "test.prefix", title: "Prefix", key: "Mod-k", run: () => void ran.push("prefix") });
    installKeyHandler();
    const press = (k: string, code: string, mods: Partial<KeyboardEvent> = {}) => {
      const e = { ...key(k, code, mods), isComposing: false, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;
      listeners.forEach((l) => l(e));
      return e;
    };
    let changes = 0;
    const off = onChordChange(() => changes++);
    const mod = isMac ? { metaKey: true } : { ctrlKey: true };

    // Holding ⌘ alone does nothing; ⌘K starts the chord.
    expect(press("Meta", "MetaLeft", mod).preventDefault).not.toHaveBeenCalled();
    expect(press("k", "KeyK", mod).preventDefault).toHaveBeenCalled();
    expect(pendingChord()).toBe("Mod-k");
    press("j", "KeyJ", mod);
    await vi.runAllTimersAsync();
    expect(ran).toEqual(["chord"]);
    expect(pendingChord()).toBeNull();

    // Unfollowed, the prefix's own command runs once the wait is over.
    press("k", "KeyK", mod);
    await vi.advanceTimersByTimeAsync(CHORD_TIMEOUT_MS - 10);
    expect(ran).toEqual(["chord"]);
    await vi.advanceTimersByTimeAsync(20);
    expect(ran).toEqual(["chord", "prefix"]);
    expect(pendingChord()).toBeNull();
    expect(changes).toBe(4);
    off();
    vi.unstubAllGlobals();
  });
});

describe("file icons", () => {
  it("maps file names before extensions", () => {
    expect(fileKind("/w/Dockerfile")).toBe("build");
    expect(fileKind("/w/Makefile")).toBe("build");
    expect(fileKind("/w/docker-compose.yml")).toBe("build");
    expect(fileKind("/w/package-lock.json")).toBe("lock");
    expect(fileKind("/w/Cargo.lock")).toBe("lock");
    expect(fileKind("/w/package.json")).toBe("data");
    expect(fileKind("/w/.env")).toBe("config");
    expect(fileKind("/w/.env.production")).toBe("config");
    expect(fileKind("/w/.gitignore")).toBe("config");
    expect(fileKind("/w/.zshrc")).toBe("shell");
    expect(fileKind("/w/README")).toBe("text");
    expect(fileKind("/w/go.mod")).toBe("go");
  });

  it("maps extensions, case-insensitively", () => {
    expect(fileKind("a/views.py")).toBe("python");
    expect(fileKind("a/App.TSX")).toBe("tsx");
    expect(fileKind("a/types.d.ts")).toBe("ts");
    expect(fileKind("a/index.mjs")).toBe("js");
    expect(fileKind("a/main.rs")).toBe("rust");
    expect(fileKind("a/main.go")).toBe("go");
    expect(fileKind("a/site.scss")).toBe("css");
    expect(fileKind("a/conf.toml")).toBe("data");
    expect(fileKind("a/notes.md")).toBe("text");
    expect(fileKind("a/run.sh")).toBe("shell");
    expect(fileKind("a/logo.svg")).toBe("image");
    expect(fileKind("a/thing.unknown")).toBe("file");
    expect(fileKind("a/noext")).toBe("file");
    // C, C++, Java, Ruby and Swift (written by the local model, adjusted).
    expect(fileKind("a/main.hpp")).toBe("cpp");
    expect(fileKind("a/Rakefile.rake")).toBe("ruby");
    expect(fileKind("a/main.c")).toBe("c");
    expect(fileKind("a/main.h")).toBe("c");
    expect(fileKind("a/main.cpp")).toBe("cpp");
    expect(fileKind("a/main.cxx")).toBe("cpp");
    expect(fileKind("a/main.cc")).toBe("cpp");
    expect(fileKind("a/main.java")).toBe("java");
    expect(fileKind("a/main.rb")).toBe("ruby");
    expect(fileKind("a/main.swift")).toBe("swift");
  });

  it("treats HTML under a templates folder as a template", () => {
    expect(fileKind("/w/app/templates/base.html")).toBe("template");
    expect(fileKind("/w/site/index.html")).toBe("html");
    expect(fileKind("/w/page.jinja2")).toBe("template");
  });
});

describe("settings", () => {
  it("strips comments and trailing commas but not // inside strings", () => {
    const src = `{
      // a comment
      "url": "https://example.com", /* block */
      "list": [1, 2,],
    }`;
    expect(JSON.parse(stripJsonc(src))).toEqual({ url: "https://example.com", list: [1, 2] });
    expect(JSON.parse(stripJsonc(`{"q": "say \\"hi\\" // not a comment"}`))).toEqual({ q: 'say "hi" // not a comment' });
    // An escaped quote must not end the string early, or the comment after it would be kept.
    expect(JSON.parse(stripJsonc(`{"a": "\\"", "b": 1 // c\n}`))).toEqual({ a: '"', b: 1 });
  });

  it("deep-merges objects and replaces arrays", () => {
    expect(deepMerge({ a: { b: 1, c: 2 }, l: [1, 2] }, { a: { c: 3 }, l: [9] })).toEqual({ a: { b: 1, c: 3 }, l: [9] });
  });

  it("the starter template parses to the defaults", () => {
    expect(parseSettings(SETTINGS_TEMPLATE)).toEqual(DEFAULT_SETTINGS);
  });

  it("user values override defaults without dropping the rest", () => {
    const s = parseSettings(`{ "fontSize": 16, "languageServers": { "python": { "command": "pylsp", "args": [] } } }`);
    expect(s.fontSize).toBe(16);
    expect(s.languageServers.python!.command).toBe("pylsp");
    expect(parseSettings(`{ "languageServers": { "python": null } }`).languageServers.python).toBeNull();
    expect(() => parseSettings("[1]")).toThrow();
  });
});

describe("editing settings.json", () => {
  it("adds a key to the template without touching the comments", () => {
    const out = setSettingInText(SETTINGS_TEMPLATE, "theme", "Nord");
    expect(parseSettings(out).theme).toBe("Nord");
    expect(out).toContain('// "theme": "Loom Light"'); // the commented example is left alone
    expect(out.split("\n").length).toBe(SETTINGS_TEMPLATE.split("\n").length + 1);
  });

  it("replaces an existing value in place, including quoted names and booleans", () => {
    let t = `{\n  "theme": "Dark+", // mine\n  "autoTheme": false\n}`;
    t = setSettingInText(t, "theme", 'Odd "name"');
    t = setSettingInText(t, "autoTheme", true);
    expect(t).toBe(`{\n  "theme": "Odd \\"name\\"", // mine\n  "autoTheme": true\n}`);
    expect(parseSettings(t).theme).toBe('Odd "name"');
    // A one-line file: the key isn't at the start of a line.
    const one = setSettingInText(`{ "theme": "GitHub Light" }`, "theme", "Nord");
    expect(one).toBe(`{ "theme": "Nord" }`);
    expect(setSettingInText(`{ "fontSize": 14, "theme": "A" }`, "theme", "B")).toBe(`{ "fontSize": 14, "theme": "B" }`);
    // A key that merely ends with the name isn't touched.
    expect(setSettingInText(`{ "darkTheme": "x" }`, "theme", "y")).toContain('"darkTheme": "x"');
  });
});

describe("themes", () => {
  it("every theme defines every colour, all valid hex", () => {
    const keys = Object.keys(THEMES[0].colors).sort();
    for (const t of THEMES) {
      expect(Object.keys(t.colors).sort(), t.name).toEqual(keys);
      for (const [k, v] of Object.entries(t.colors)) expect(v, `${t.name}.${k}`).toMatch(/^#[0-9a-f]{6}$/i);
    }
    expect(new Set(THEMES.map((t) => t.name)).size).toBe(THEMES.length);
  });

  it("text on the accent colour is readable in every theme", () => {
    for (const t of THEMES) expect(contrast(t.colors.onAccent, t.colors.accent), t.name).toBeGreaterThan(3);
  });

  it("mixes colours", () => {
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(mix("#102030", "#102030", 0.3)).toBe("#102030");
  });
});

describe("fuzzy matching", () => {
  it("requires letters in order", () => {
    expect(fuzzyMatch("fed", "src/editor/FileEditor.tsx")).not.toBeNull();
    expect(fuzzyMatch("xyz", "src/editor/FileEditor.tsx")).toBeNull();
  });

  it("ranks word-start and file-name matches first", () => {
    const files = ["src/fixtures/editor-old/data.json", "src/editor/FileEditor.tsx", "docs/feed.md"];
    expect(fuzzyFilter("fileed", files, (f) => f)[0].item).toBe("src/editor/FileEditor.tsx");
    expect(fuzzyFilter("feed", files, (f) => f)[0].item).toBe("docs/feed.md");
  });

  it("prefers word starts over letters buried mid-word", () => {
    // Same length, same folder: only the boundary bonus separates them.
    const files = ["lib/xfxoxo.ts", "lib/FooBar.ts"];
    expect(fuzzyFilter("fb", files, (f) => f)[0].item).toBe("lib/FooBar.ts");
    const a = fuzzyMatch("fb", "lib/FooBar.ts")!;
    const b = fuzzyMatch("fb", "lib/afxbxx.ts")!;
    expect(a.score).toBeGreaterThan(b.score);
  });

  it("returns highlight indices that spell the query", () => {
    const cand = "src/workspace.ts";
    const m = fuzzyMatch("wsp", cand)!;
    expect(m.indices.map((i) => cand[i].toLowerCase()).join("")).toBe("wsp");
  });
});

describe("LSP positions", () => {
  const doc = Text.of(["def f():", "    return 'é✓'", ""]);

  it("converts offsets to line/character and back", () => {
    const pos = doc.line(2).from + 4;
    expect(toLsp(doc, pos)).toEqual({ line: 1, character: 4 });
    expect(fromLsp(doc, { line: 1, character: 4 })).toBe(pos);
  });

  it("clamps positions past the end of a line or the file", () => {
    expect(fromLsp(doc, { line: 0, character: 999 })).toBe(doc.line(1).to);
    expect(fromLsp(doc, { line: 99, character: 0 })).toBe(doc.length);
  });

  it("round-trips file URIs with spaces and unicode", () => {
    const p = "/Users/me/My Projects/café.py";
    expect(pathToUri(p)).toBe("file:///Users/me/My%20Projects/caf%C3%A9.py");
    expect(uriToPath(pathToUri(p))).toBe(p);
  });

  it("converts LSP snippets to CodeMirror snippets", () => {
    expect(convertSnippet("print(${1:value})$0")).toBe("print(${value})${}");
    expect(convertSnippet("f(${1}, $2)")).toBe("f(${}, ${})");
  });
});

describe("JSON-RPC client", () => {
  function fake() {
    const sent: Record<string, unknown>[] = [];
    const client = new LspClient((json) => void sent.push(JSON.parse(json)));
    return { sent, client };
  }

  it("matches responses to requests by id", async () => {
    const { sent, client } = fake();
    const a = client.request("a", {});
    const b = client.request("b", {});
    await client.handle(JSON.stringify({ jsonrpc: "2.0", id: sent[1].id, result: "B" }));
    await client.handle(JSON.stringify({ jsonrpc: "2.0", id: sent[0].id, result: "A" }));
    expect(await a).toBe("A");
    expect(await b).toBe("B");
  });

  it("rejects on an error response", async () => {
    const { sent, client } = fake();
    const p = client.request("x", {});
    await client.handle(JSON.stringify({ jsonrpc: "2.0", id: sent[0].id, error: { code: -32601, message: "nope" } }));
    await expect(p).rejects.toBeInstanceOf(RpcError);
  });

  it("answers server requests, including ones it doesn't know", async () => {
    const { sent, client } = fake();
    client.onRequest("workspace/configuration", () => [{ pythonPath: "/x" }]);
    await client.handle(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "workspace/configuration", params: {} }));
    await client.handle(JSON.stringify({ jsonrpc: "2.0", id: 8, method: "something/new", params: {} }));
    expect(sent[0]).toEqual({ jsonrpc: "2.0", id: 7, result: [{ pythonPath: "/x" }] });
    expect((sent[1] as { error: { code: number } }).error.code).toBe(-32601);
  });

  it("delivers notifications and ignores garbage", async () => {
    const { client } = fake();
    let got: unknown = null;
    client.onNotification("textDocument/publishDiagnostics", (p) => (got = p));
    await client.handle("not json");
    await client.handle(JSON.stringify({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri: "u" } }));
    expect(got).toEqual({ uri: "u" });
  });

  it("fails in-flight requests when disposed", async () => {
    const { client } = fake();
    const p = client.request("slow", {});
    client.dispose("server crashed");
    await expect(p).rejects.toThrow("server crashed");
  });
});

describe("VS Code theme import", () => {
  it("turns 3-, 4-, 6- and 8-digit hex into opaque colours, blending alpha over the background", () => {
    expect(solid("#ABC", "#000000")).toBe("#aabbcc");
    expect(solid("#ff000080", "#000000")).toBe("#800000");
    expect(solid("#ffffff00", "#123456")).toBe("#123456");
    expect(solid("#f008", "#ffffff")).toBe("#ff7777");
    expect(solid("#1e1e1e", "#ffffff")).toBe("#1e1e1e");
    for (const bad of [undefined, "", "red", "transparent", "#12345", "#gggggg"]) expect(solid(bad, "#000000")).toBeUndefined();
  });

  it("matches TextMate selectors by prefix, most specific first, later rules winning ties", () => {
    expect(scopeScore("keyword", "keyword.control.flow")).toBe(1);
    expect(scopeScore("keyword.control", "keyword.control.flow")).toBe(2);
    expect(scopeScore("keyword.con", "keyword.control")).toBe(0);
    expect(scopeScore("source.python keyword", "keyword.control")).toBe(0);
    const rules = [
      { scope: "keyword", settings: { foreground: "#111111" } },
      { scope: ["storage", "keyword.control"], settings: { foreground: "#222222" } },
      { scope: "keyword.control", settings: { fontStyle: "italic" } }, // no colour: doesn't count
      { scope: "string, constant.numeric", settings: { foreground: "#333333" } },
      { scope: "string", settings: { foreground: "#444444" } },
    ];
    expect(tokenColor(rules, "keyword.control")).toBe("#222222");
    expect(tokenColor(rules, "keyword.operator")).toBe("#111111");
    expect(tokenColor(rules, "constant.numeric")).toBe("#333333");
    expect(tokenColor(rules, "string.quoted.double")).toBe("#444444");
    expect(tokenColor(rules, "comment")).toBeUndefined();
  });

  it("follows include chains, with the including theme winning", () => {
    const files: Record<string, string> = {
      "themes/child.json": `{ // comments and trailing commas are fine
        "include": "./base/vs.json",
        "colors": { "editor.background": "#101010", },
        "tokenColors": [{ "scope": "keyword", "settings": { "foreground": "#ff0000" } }],
      }`,
      "themes/base/vs.json": `{ "include": "../../shared/core.json", "colors": { "editor.background": "#202020", "editor.foreground": "#eeeeee" },
        "tokenColors": [{ "scope": "keyword", "settings": { "foreground": "#0000ff" } }] }`,
      "shared/core.json": `{ "colors": { "focusBorder": "#00aaff" }, "tokenColors": "./syntax.json" }`,
      "shared/syntax.json": `{ "tokenColors": [{ "scope": "string", "settings": { "foreground": "#00ff00" } }] }`,
    };
    const vs = loadVsTheme("themes/child.json", (p) => files[p]);
    expect(vs.colors).toEqual({ "editor.background": "#101010", "editor.foreground": "#eeeeee", focusBorder: "#00aaff" });
    const rules = vs.tokenColors as { settings: { foreground: string } }[];
    expect(rules.map((r) => r.settings.foreground)).toEqual(["#00ff00", "#0000ff", "#ff0000"]);
    expect(tokenColor(vs.tokenColors as never, "keyword")).toBe("#ff0000");
    expect(() => loadVsTheme("themes/nope.json", (p) => files[p])).toThrow(/missing/);
    expect(joinRelative("themes/base", "../../shared/./core.json")).toBe("shared/core.json");
  });

  const draculaLike: VsTheme = {
    colors: {
      "editor.background": "#282A36",
      "editor.foreground": "#F8F8F2",
      "sideBar.background": "#21222C",
      "panel.background": "#1d1e26",
      "editorWidget.background": "#343746",
      "focusBorder": "#6272A4", // too grey to be the accent
      "button.background": "#44475A",
      "activityBarBadge.background": "#FF79C6",
      "editor.selectionBackground": "#44475A",
      "editor.lineHighlightBackground": "#ffffff10",
      "editorCursor.foreground": "#F8F8F0",
      "editorLineNumber.foreground": "#6272A4",
      "editorError.foreground": "#FF5555",
      "editorWarning.foreground": "#FFB86C",
      "gitDecoration.addedResourceForeground": "#50FA7B",
      "gitDecoration.modifiedResourceForeground": "#8BE9FD",
    },
    tokenColors: [
      { scope: "comment", settings: { foreground: "#6272A4" } },
      { scope: "string", settings: { foreground: "#F1FA8C" } },
      { scope: "constant.numeric", settings: { foreground: "#BD93F9" } },
      { scope: "constant.language", settings: { foreground: "#BD93F9" } },
      { scope: "keyword", settings: { foreground: "#FF79C6" } },
      { scope: "entity.name.function", settings: { foreground: "#50FA7B" } },
      { scope: "support.type", settings: { foreground: "#8BE9FD" } },
      { scope: "variable.other.property", settings: { foreground: "#FFB86C" } },
    ],
  };

  it("maps workbench and token colours onto Loom's", () => {
    const t = convertVsTheme(draculaLike, { name: "Dracula Theme", family: "Dracula Official", uiTheme: "vs-dark" });
    expect(t).toMatchObject({ name: "Dracula Theme", family: "Dracula Official", dark: true });
    expect(t.colors).toMatchObject({
      bg: "#282a36", text: "#f8f8f2", chrome: "#21222c", panel: "#1d1e26", raised: "#343746",
      accent: "#ff79c6", selection: "#44475a", lineHighlight: "#353743", cursor: "#f8f8f0", muted: "#6272a4",
      kw: "#ff79c6", str: "#f1fa8c", num: "#bd93f9", constant: "#bd93f9", comment: "#6272a4", fn: "#50fa7b",
      type: "#8be9fd", prop: "#ffb86c", op: "#ff79c6", // keyword.operator falls back to the keyword rule
      error: "#ff5555", warning: "#ffb86c", added: "#50fa7b", modified: "#8be9fd",
    });
    expect(Object.keys(t.colors).sort()).toEqual(Object.keys(THEMES[0].colors).sort());
    expect(contrast(t.colors.onAccent, t.colors.accent)).toBeGreaterThan(3);
  });

  it("fills in what a sparse theme leaves out", () => {
    const light = convertVsTheme({ colors: { "editor.background": "#fafafa" } }, { name: "Bare", family: "x", uiTheme: "vs" });
    expect(light.dark).toBe(false);
    expect(Object.values(light.colors).every((v) => /^#[0-9a-f]{6}$/.test(v))).toBe(true);
    expect(light.colors.bg).toBe("#fafafa");
    expect(light.colors.kw).toBe("#0000ff"); // Light+ token colours
    expect(Object.keys(light.colors).sort()).toEqual(Object.keys(THEMES[0].colors).sort());
    // No uiTheme: the theme's own "type" decides, and only hc-black/vs-dark count as dark.
    expect(convertVsTheme({ type: "light" }, { name: "a", family: "x" }).dark).toBe(false);
    expect(convertVsTheme({}, { name: "a", family: "x", uiTheme: "hc-black" }).dark).toBe(true);
    expect(convertVsTheme({}, { name: "a", family: "x", uiTheme: "hc-light" }).dark).toBe(false);
  });

  it("keeps text readable on high-contrast selections", () => {
    const hc = convertVsTheme(
      { colors: { "editor.background": "#000000", "editor.foreground": "#ffffff", "editor.selectionBackground": "#ffffff", focusBorder: "#f38518" } },
      { name: "HC", family: "x", uiTheme: "hc-black" },
    );
    expect(contrast(hc.colors.selection, hc.colors.text)).toBeGreaterThan(2);
  });

  it("disambiguates names that clash with existing themes", () => {
    const taken = new Set(["Dracula", "Catppuccin Mocha", "Catppuccin Mocha (Catppuccin)"]);
    expect(uniqueName("Dracula Theme", "Dracula", taken)).toBe("Dracula Theme");
    expect(uniqueName("Dracula", "Dracula Official", taken)).toBe("Dracula (Dracula Official)");
    expect(uniqueName("Catppuccin Mocha", "Catppuccin", taken)).toBe("Catppuccin Mocha (Catppuccin) 2");
  });

  it("builds every installed theme, renaming clashes and reporting broken files", () => {
    const ext = (id: string, displayName: string, themes: { label: string; path: string }[], contents: Record<string, string>) => ({
      id, publisher: id.split(".")[0], name: id.split(".")[1], displayName, description: "", version: "1.0.0", targetPlatform: "universal",
      themes: themes.map((t) => ({ ...t, uiTheme: "vs-dark" })), files: Object.keys(contents), contents,
    });
    const { themes, extensions } = buildThemes([
      ext("a.one", "One", [{ label: "Dracula", path: "t.json" }, { label: "Broken", path: "bad.json" }, { label: "Gone", path: "missing.json" }],
        { "t.json": `{"colors":{"editor.background":"#111111"}}`, "bad.json": "{ not json" }),
      ext("b.two", "Two", [{ label: "Dracula", path: "t.json" }], { "t.json": "{}" }),
    ]);
    expect(themes.map((t) => [t.name, t.family])).toEqual([["Dracula (One)", "One"], ["Dracula (Two)", "Two"]]);
    expect(extensions[0].themeNames).toEqual(["Dracula (One)"]);
    expect(extensions[0].problems).toHaveLength(2);
  });

  it("shortens download counts", () => {
    expect([999, 1234, 17205, 435541, 6457040, 12_000_000].map(shortCount)).toEqual(["999", "1.2K", "17K", "436K", "6.5M", "12M"]);
  });
});

describe("which language servers run", () => {
  const entry = (id: string, languages: string[], extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
    id, label: id, description: "", languages, source: "openvsx", extension: `pub.${id}`, installCommand: null,
    installedVersion: "1.0", available: true, problem: null, command: `/ext/${id}`, args: [], initializationOptions: null,
    settings: null, replaces: [], experimental: false, rootMarkers: [], ...extra,
  });
  const pyright = { python: { command: "pyright-langserver", args: ["--stdio"] } };

  it("passes a server's root markers through", () => {
    const [sk] = effectiveServers({}, [entry("sourcekit-lsp", ["swift"], { rootMarkers: ["Package.swift"] })]);
    expect(sk.rootMarkers).toEqual(["Package.swift"]);
    expect(effectiveServers({}, [entry("ruff", ["python"])])[0].rootMarkers).toBeUndefined();
  });

  it("finds a root marker in the file's folder or a parent, not above the workspace", async () => {
    const tree: Record<string, string[]> = {
      "/w": ["README.md"],
      "/w/app": ["Package.swift", "Sources"],
      "/w/app/Sources/App": ["main.swift"],
      "/w/loose": ["Embedded.swift"],
      "/": ["Package.swift"],
    };
    const names = async (dir: string) => tree[dir] ?? [];
    expect(await hasRootMarker("/w/app/Sources/App/main.swift", "/w", ["Package.swift"], names)).toBe(true);
    expect(await hasRootMarker("/w/loose/Embedded.swift", "/w", ["Package.swift"], names)).toBe(false);
    expect(await hasRootMarker("/w/app/Package.swift", "/w/", ["Package.swift"], names)).toBe(true);
  });

  it("knows which files a Swift package's targets cover", () => {
    // Wort: the package holds only the library; the app is built by an Xcode project.
    const wort = `let package = Package(
    name: "Wort",
    products: [.library(name: "WortApp2", targets: ["WortCore"])], // a product name isn't a target
    targets: [
        .target(name: "WortCore", resources: [.process("Resources")]),
        .testTarget(name: "WortCoreTests", dependencies: ["WortCore"]),
    ]
)`;
    expect(swiftPackageOwns("Sources/WortCore/Streak.swift", wort)).toBe(true);
    expect(swiftPackageOwns("Tests/WortCoreTests/StreakTests.swift", wort)).toBe(true);
    expect(swiftPackageOwns("Sources/WortApp/Store.swift", wort)).toBe(false);
    expect(swiftPackageOwns("Sources/WortApp2/x.swift", wort)).toBe(false);
    expect(swiftPackageOwns("Package.swift", wort)).toBe(true);
    // A target with its own folder.
    const custom = `.executableTarget(name: "App", path: "native/App/"),\n// .target(name: "Old")`;
    expect(swiftPackageOwns("native/App/main.swift", custom)).toBe(true);
    expect(swiftPackageOwns("Sources/Old/a.swift", custom)).toBe(false);
  });

  it("keeps looking upward when a marker doesn't own the file", async () => {
    const names = async (dir: string) => ({ "/w": ["Package.swift"], "/w/app": ["Package.swift"] } as Record<string, string[]>)[dir] ?? [];
    const owns = async (_m: string, dir: string) => dir === "/w";
    expect(await hasRootMarker("/w/app/Sources/X/a.swift", "/w", ["Package.swift"], names, owns)).toBe(true);
    expect(await hasRootMarker("/w/app/Sources/X/a.swift", "/w", ["Package.swift"], names, async () => false)).toBe(false);
  });

  it("runs the bundled pyright when nothing is installed", () => {
    const all = effectiveServers(pyright, [entry("ruff", ["python"], { available: false, command: null })]);
    expect(serversFor(all, "python").map((s) => s.name)).toEqual(["python"]);
  });

  it("several servers can serve one language, and replaces removes the default", () => {
    const all = effectiveServers(pyright, [entry("basedpyright", ["python"], { replaces: ["python"] }), entry("ruff", ["python"])]);
    expect(serversFor(all, "python").map((s) => s.name)).toEqual(["basedpyright", "ruff"]);
    expect(serversFor(all, "rust")).toEqual([]);
  });

  it("null in settings turns a catalog server off; a settings entry overrides it", () => {
    const off = effectiveServers({ ...pyright, ruff: null }, [entry("ruff", ["python"])]);
    expect(serversFor(off, "python").map((s) => s.name)).toEqual(["python"]);
    const mine = effectiveServers({ ruff: { command: "/my/ruff", args: ["server"], languages: ["python"] } }, [entry("ruff", ["python"])]);
    expect(mine).toHaveLength(1);
    expect(mine[0].command).toBe("/my/ruff");
  });

  it("a settings key without languages serves the language it's named after", () => {
    const all = effectiveServers({ go: { command: "gopls", args: [] }, typescript: { command: "tsls", args: [] } }, []);
    expect(serversFor(all, "go").map((s) => s.name)).toEqual(["go"]);
    expect(serversFor(all, "javascriptreact").map((s) => s.name)).toEqual(["typescript"]);
  });

  it("answers configuration sections by dotted path", () => {
    const cfg = { basedpyright: { analysis: { typeCheckingMode: "standard" } } };
    expect(section(cfg, "basedpyright.analysis")).toEqual({ typeCheckingMode: "standard" });
    expect(section(cfg, "basedpyright.missing")).toEqual({});
    expect(section(cfg, undefined)).toBe(cfg);
    expect(section(undefined, "x")).toEqual({});
  });
});

describe("diff line counts", () => {
  it("counts added and removed lines", () => {
    expect(lineStats("a\nb\nc\n", "a\nB\nc\nd\n")).toEqual({ added: 2, removed: 1 });
    expect(lineStats("", "x\ny")).toEqual({ added: 2, removed: 0 });
    expect(lineStats("same", "same")).toEqual({ added: 0, removed: 0 });
  });
});

describe("run configurations", () => {
  it("parses run.json with comments and rejects incomplete entries", () => {
    const c = parseRunFile(`// mine\n{ "configurations": [ { "name": "Server", "command": "x", "env": { "A": "1" } }, ] }`);
    expect(c).toEqual([{ name: "Server", command: "x", cwd: undefined, env: { A: "1" }, source: "run.json" }]);
    expect(() => parseRunFile(`{ "configurations": [ { "name": "x" } ] }`)).toThrow(/command/);
    expect(() => parseRunFile(`{}`)).toThrow(/configurations/);
  });

  it("detects Django, package scripts (with the right package manager), Cargo, Go and make", () => {
    const names = (n: string[]) => new Set(n);
    const django = detect({ names: names(["manage.py", "requirements.txt"]) }).map((c) => c.command);
    expect(django).toEqual(["${python} manage.py runserver", "${python} manage.py test"]);
    const js = detect({ names: names(["package.json", "pnpm-lock.yaml"]), packageJson: { scripts: { build: "x", lint: "y", dev: "z" } } });
    expect(js.map((c) => c.name)).toEqual(["pnpm: dev", "pnpm: build", "pnpm: lint"]);
    expect(js[0].command).toBe("pnpm dev");
    expect(detect({ names: names(["package.json"]), packageJson: { scripts: { test: "t" } } })[0].command).toBe("npm run test");
    expect(detect({ names: names(["Cargo.toml", "go.mod"]) }).map((c) => c.command)).toEqual(["cargo run", "cargo test", "go run .", "go test ./..."]);
    expect(detect({ names: names(["main.py"]) })[0].command).toBe("${python} main.py");
    expect(detect({ names: names([]) })).toEqual([]);
  });

  it("finds make targets but not variables, patterns or .PHONY", () => {
    expect(makeTargets(".PHONY: all test\nCC := gcc\nall: build\nbuild:\n\tcc x\n%.o: %.c\ntest: build\n")).toEqual(["all", "build", "test"]);
  });

  it("expands variables and quotes paths for the shell", () => {
    const v = { workspaceFolder: "/p", file: "/p/My App/run me.py", python: "/p/.venv/bin/python" };
    expect(expand("${python} ${file}", v)).toBe("/p/.venv/bin/python '/p/My App/run me.py'");
    expect(expand("${fileDirname}", v, false)).toBe("/p/My App");
    expect(expand("echo ${fileBasename} $HOME ${UNKNOWN}", v)).toBe("echo 'run me.py' $HOME ${UNKNOWN}");
    expect(() => expand("${file}", { ...v, file: null })).toThrow(/open file/);
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
  });

  it("knows how to run the current file by type", () => {
    expect(currentFileConfig("/a/b.py")?.command).toBe("${python} ${file}");
    expect(currentFileConfig("/a/b.txt")).toBeNull();
    expect(currentFileConfig(null)).toBeNull();
  });

  it("the run.json template round-trips through the parser", () => {
    const detected = detect({ names: new Set(["manage.py"]) });
    expect(parseRunFile(runFileTemplate(detected)).map((c) => c.command)).toEqual(detected.map((c) => c.command));
  });
});

describe("terminal file links", () => {
  it("finds path:line[:col] references", () => {
    const l = findFileLinks("error: app/views.py:42:7 something, also ./src/main.rs:3");
    expect(l.map((x) => [x.path, x.line, x.col])).toEqual([["app/views.py", 42, 7], ["./src/main.rs", 3, undefined]]);
    const line = "error: app/views.py:42:7 something";
    expect(line.slice(l[0].start, l[0].end)).toBe("app/views.py:42:7");
  });

  it("finds Python traceback lines once", () => {
    const l = findFileLinks('  File "/Users/me/app/views.py", line 12, in index');
    expect(l).toHaveLength(1);
    expect([l[0].path, l[0].line]).toEqual(["/Users/me/app/views.py", 12]);
  });

  it("ignores URLs, times and plain numbers", () => {
    expect(findFileLinks("Starting at http://127.0.0.1:8000/ at 10:42:01, port 8000")).toEqual([]);
  });
});

describe("merge conflicts", () => {
  const two = "top\n<<<<<<< HEAD\nours 1\n=======\ntheirs 1\n>>>>>>> feature\nmiddle\n<<<<<<< HEAD\nours 2\n||||||| base\nold 2\n=======\ntheirs 2\n>>>>>>> feature\nend\n";

  it("finds blocks, labels and sides (with and without a base section)", () => {
    const c = parseConflicts(two);
    expect(c).toHaveLength(2);
    expect([c[0].currentLabel, c[0].incomingLabel]).toEqual(["HEAD", "feature"]);
    expect([c[0].current, c[0].incoming, c[0].base]).toEqual(["ours 1\n", "theirs 1\n", null]);
    expect([c[1].current, c[1].base, c[1].incoming]).toEqual(["ours 2\n", "old 2\n", "theirs 2\n"]);
    expect(two.slice(c[0].from, c[0].to)).toBe("<<<<<<< HEAD\nours 1\n=======\ntheirs 1\n>>>>>>> feature\n");
  });

  it("resolves each way", () => {
    const [c] = parseConflicts(two);
    expect(resolution(c, "both")).toBe("ours 1\ntheirs 1\n");
    expect(resolveAll(two, "current")).toBe("top\nours 1\nmiddle\nours 2\nend\n");
    expect(resolveAll(two, "incoming")).toBe("top\ntheirs 1\nmiddle\ntheirs 2\nend\n");
    expect(resolveAll(two, "base")).toBe("top\nmiddle\nold 2\nend\n");
  });

  it("handles an empty side, a block at the end of the file, and ignores broken markers", () => {
    const t = "<<<<<<< HEAD\n=======\nadded\n>>>>>>> x";
    expect(resolveAll(t, "current")).toBe("");
    expect(resolveAll(t, "incoming")).toBe("added\n");
    expect(parseConflicts("<<<<<<< HEAD\nno separator\n>>>>>>> x\n")).toEqual([]);
    expect(parseConflicts("a ======= b\nplain text")).toEqual([]);
  });
});

describe("naming the sides of a conflict", () => {
  const commit = { sha: "a1b2c3d", subject: "x", author: "M", date: 0 };
  const labels = { current: "HEAD", incoming: "feature" };

  it("a merge: your branch vs the incoming one, buttons named after them", () => {
    const d = describeSides({ kind: "merge", current: { branch: "main", commit }, incoming: { branch: "feature/discounts", commit } }, labels);
    expect(d.current.title).toBe("Your branch: main");
    expect(d.incoming.title).toBe("Incoming from feature/discounts");
    expect([d.current.keep, d.incoming.keep]).toEqual(["Keep main", "Keep feature/discounts"]);
  });

  it("a rebase flips git's meaning: the first half is the base, the second is your change", () => {
    const d = describeSides({ kind: "rebase", current: { branch: "main", commit }, incoming: { branch: "topic", commit } }, labels);
    expect(d.current.title).toBe("Already on main");
    expect(d.incoming.title).toBe("Your change being replayed (topic)");
    expect([d.current.keep, d.incoming.keep]).toEqual(["Keep main's version", "Keep your change"]);
  });

  it("falls back to the marker labels, and recognises a stash pop", () => {
    expect(describeSides(null, labels).incoming.title).toBe("Incoming (feature)");
    const stash = describeSides(null, { current: "Updated upstream", incoming: "Stashed changes" });
    expect([stash.current.title, stash.incoming.title]).toEqual(["Your working copy", "From your stash"]);
  });
});
