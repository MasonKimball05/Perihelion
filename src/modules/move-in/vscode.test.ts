import { describe, expect, it } from "vitest";
import { COMMANDS, everywhere, toBinding } from "./keys";
import { losers, makePlan, writesFor, type Files, type Here } from "./vscode";

const here = (over: Partial<Here> = {}): Here => ({
  settingsText: "{}",
  snippets: new Map(),
  themes: ["Perihelion Dark", "High Contrast Dark", "Dracula"],
  extensionThemes: new Map(),
  commands: [
    { id: "palette.files", title: "Go to File…", key: "Mod-p" },
    { id: "edit.deleteLine", title: "Delete Line", key: "" },
    { id: "claude.quickExplain", title: "Quick Explain", key: "Mod-Alt-e" },
    { id: "terminal.toggle", title: "Toggle Terminal", key: "Ctrl-`" },
  ],
  mac: true,
  os: "osx",
  ...over,
});
const plan = (files: { settings?: unknown; keybindings?: unknown; snippets?: Files["snippets"] }, over?: Partial<Here>) =>
  makePlan({ settings: files.settings === undefined ? undefined : JSON.stringify(files.settings), keybindings: files.keybindings === undefined ? undefined : JSON.stringify(files.keybindings), snippets: files.snippets ?? [] }, here(over));
const writes = (p: ReturnType<typeof plan>) => Object.fromEntries(p.settings.flatMap((i) => i.writes).map(([k, v]) => [k.join("/"), v]));

describe("settings from VS Code", () => {
  it("become Perihelion's, by name and by value", () => {
    const p = plan({
      settings: {
        "editor.fontSize": 15, "editor.lineHeight": 30, "editor.renderWhitespace": "none", "editor.rulers": [80, { column: 100, color: "#f00" }],
        "editor.codeActionsOnSave": { "source.fixAll": "explicit", "source.organizeImports": "never" }, "editor.wordWrap": "on",
        "terminal.integrated.fontSize": 14, "[python][go]": { "editor.tabSize": 8 },
      },
    });
    expect(writes(p)).toEqual({
      fontSize: 15, lineHeight: 2, showWhitespace: "off", rulers: [80, 100], codeActionsOnSave: ["source.fixAll"], wordWrap: true,
      "terminal/fontSize": 14, "[python]/tabSize": 8, "[go]/tabSize": 8,
    });
  });

  it("aren't offered when they're what you have", () => {
    const p = plan({ settings: { "editor.fontSize": 13, "editor.tabSize": 2, "[go]": { "editor.tabSize": 4 } } }, { settingsText: '{ "tabSize": 2, "[go]": { "tabSize": 4 } }' });
    expect(p.settings).toEqual([]);
    expect(p.same).toBe(3);
  });

  it("say where they differ", () => {
    const [save] = plan({ settings: { "files.autoSave": "afterDelay" } }).settings;
    expect(save).toMatchObject({ label: "Auto save", was: "Off", writes: [[["autoSave"], "onFocusChange"]] });
    expect(save.note).toContain("leave the file");
  });

  it("list what stays behind, without its value", () => {
    const p = plan({ settings: { "editor.minimap.enabled": false, "gitlens.token": "a secret", "gitlens.mode": "x", "editor.fontSize": "big", "editor.lineHeight": 0 } });
    expect(p.settings).toEqual([]);
    expect(p.left.map((l) => l.name)).toEqual(["editor.minimap.enabled", "editor.fontSize", "gitlens"]);
    expect(p.left[2].why).toBe("2 settings of a VS Code extension");
    expect(JSON.stringify(p)).not.toContain("secret");
  });

  it("find the theme here, in an extension, or not at all", () => {
    const from = new Map([["Ayu", { namespace: "teabyii", name: "ayu", label: "Ayu Dark" }]]);
    const theme = (t: string) => plan({ settings: { "workbench.colorTheme": t } }, { extensionThemes: from });
    expect(theme("Default High Contrast").settings[0].writes).toEqual([[["theme"], "High Contrast Dark"]]);
    expect(theme("dracula").settings[0].writes).toEqual([[["theme"], "Dracula"]]);
    expect(theme("Ayu").settings[0].install).toEqual({ namespace: "teabyii", name: "ayu", theme: "Ayu Dark" });
    const installed = plan({ settings: { "workbench.colorTheme": "Ayu" } }, { extensionThemes: from, themes: ["Ayu Dark"], settingsText: '{ "theme": "Ayu Dark" }' });
    expect(installed).toMatchObject({ settings: [], same: 1 });
    expect(theme("Gone").left[0].name).toContain("Gone");
  });

  it("can have comments, and a mistake in them is said", () => {
    expect(makePlan({ settings: '\uFEFF{ // mine\n "editor.tabSize": 2, }', snippets: [] }, here()).settings).toHaveLength(1);
    expect(() => makePlan({ settings: "{ oops", snippets: [] }, here())).toThrow(/settings\.json has a mistake/);
    expect(makePlan({ settings: "", keybindings: "", snippets: [] }, here())).toMatchObject({ settings: [], left: [] });
  });
});

describe("shortcuts from VS Code", () => {
  it("are written Perihelion's way", () => {
    expect(toBinding("shift+cmd+k", true)).toBe("Mod-Shift-k");
    expect(toBinding("cmd+k ctrl+up", true)).toBe("Mod-k Ctrl-ArrowUp");
    expect(toBinding("cmd+k z", true)).toBe("Mod-k z");
    expect(toBinding("ctrl+shift+f5", false)).toBe("Mod-Shift-F5");
    expect(toBinding("f5", false)).toBe("F5");
    for (const k of ["j", "shift+enter", "cmd+numpad_add", "[KeyA]", "cmd+space"]) expect(toBinding(k, true), k).toBeNull();
    expect(toBinding("win+e", false)).toBeNull();
  });

  it("come along when the command is here and it works everywhere", () => {
    const p = plan({
      keybindings: [
        { key: "cmd+e", command: "workbench.action.quickOpen" },
        { key: "cmd+alt+e", command: "editor.action.deleteLines", when: "textInputFocus && !editorReadonly" },
        { key: "cmd+j", command: "workbench.action.terminal.toggleTerminal", when: "resourceLangId == go" },
        { key: "cmd+1", command: "toString" },
        { key: "ctrl+`", command: "-workbench.action.terminal.toggleTerminal" },
      ],
    });
    expect(p.keys.map((k) => k.key)).toEqual([
      { command: "palette.files", binding: "Mod-e" },
      { command: "edit.deleteLine", binding: "Mod-Alt-e" },
      { command: "terminal.toggle", binding: "" },
    ]);
    expect(p.left).toHaveLength(2); // the one for Go files, and the one that isn't a command
  });

  it("take a key from the command that had it, unless that one moves too", () => {
    const { commands } = here();
    const p = plan({ keybindings: [{ key: "cmd+alt+e", command: "editor.action.deleteLines" }, { key: "cmd+p", command: "workbench.action.terminal.toggleTerminal" }, { key: "cmd+e", command: "workbench.action.quickOpen" }] });
    expect(losers(p.keys, commands).map((l) => l.id)).toEqual(["claude.quickExplain"]);
    // Leaving Go to File where it is means the terminal takes its key.
    const chosen = p.keys.filter((k) => k.key!.command !== "palette.files");
    expect(writesFor(chosen, commands)).toContainEqual([["keybindings", "palette.files"], ""]);
  });

  it("know when a condition always holds", () => {
    expect(everywhere(undefined) && everywhere("editorTextFocus && !editorReadonly") && everywhere("editorHasRenameProvider && editorTextFocus")).toBe(true);
    expect(everywhere("editorTextFocus && vim.active") || everywhere("a || b")).toBe(false);
  });

  it("point at commands that exist", () => {
    const code = Object.entries(import.meta.glob<string>("/src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }))
      .filter(([name]) => !name.includes("/move-in/") && !name.endsWith(".test.ts") && !name.endsWith("menuSpec.ts"))
      .map(([, text]) => text)
      .join("\n");
    const missing = Object.values(COMMANDS).filter((id) => !code.includes(`"${id}"`));
    expect(missing).toEqual([]);
  });
});

describe("snippets from VS Code", () => {
  const go = JSON.stringify({ Main: { prefix: "main", body: "x" }, Err: { prefix: "err", body: ["if err != nil {", "}"] } });
  it("come over whole, or join the ones you have", () => {
    expect(plan({ snippets: [{ name: "go.json", text: go }] }).snippets[0].file).toEqual({ name: "go.json", text: go });
    const mine = '{\n  // my own\n  "Main": { "prefix": "main", "body": "mine" }\n}\n';
    const p = plan({ snippets: [{ name: "go.json", text: go }] }, { snippets: new Map([["go.json", mine]]) });
    expect(p.snippets[0].value).toBe("1 snippet");
    expect(p.snippets[0].file!.text).toContain("// my own");
    expect(p.snippets[0].file!.text).toContain('"body": "mine"');
    expect(p.snippets[0].file!.text).toContain("if err != nil");
    expect(plan({ snippets: [{ name: "go.json", text: go }] }, { snippets: new Map([["go.json", go]]) }).snippets).toEqual([]);
  });
  it("skip VS Code's empty files, and say which are broken", () => {
    const p = plan({ snippets: [{ name: "go.json", text: "{\n// Place your snippets here\n}" }, { name: "c.json", text: "{ oops" }] });
    expect(p.snippets).toEqual([]);
    expect(p.left).toHaveLength(1);
  });
});
