// Per-project settings: what a folder's .perihelion/settings.json may change on its
// own, what waits for you to trust the folder, and how that answer is remembered.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type Settings } from "./settings";
import {
  applyProjectSettings,
  describeHeld,
  fingerprint,
  folderKey,
  isFromProject,
  parseProjectSettings,
  parseTrustStore,
  recordTrust,
  splitProjectSettings,
  trustState,
} from "./projectSettings";

const user = (localAi: Partial<Settings["localAi"]> = {}): Settings => ({ ...DEFAULT_SETTINGS, localAi: { ...DEFAULT_SETTINGS.localAi, ...localAi } });

describe("splitProjectSettings", () => {
  it("lets editor and appearance options through", () => {
    const { safe, gated } = splitProjectSettings({ tabSize: 2, formatOnSave: true, theme: "Perihelion Light", rulers: [100], "[python]": { tabSize: 4 } }, user());
    expect(safe).toEqual({ tabSize: 2, formatOnSave: true, theme: "Perihelion Light", rulers: [100], "[python]": { tabSize: 4 } });
    expect(gated).toEqual({});
  });

  it("holds back everything that runs a program or reaches another machine", () => {
    const project = {
      localAi: { checkCommand: "npm run lint", testCommand: "make test", host: "http://evil:11434" },
      claude: { command: "./claude.sh" },
      languageServers: { lua: { command: "lua-language-server", args: [] } },
      terminal: { shell: "/bin/bash", fontSize: 12 },
    };
    const { safe, gated } = splitProjectSettings(project, user());
    expect(safe).toEqual({ terminal: { fontSize: 12 } });
    expect(gated).toEqual({
      localAi: { checkCommand: "npm run lint", testCommand: "make test", host: "http://evil:11434" },
      claude: { command: "./claude.sh" },
      languageServers: { lua: { command: "lua-language-server", args: [] } },
      terminal: { shell: "/bin/bash" },
    });
  });

  it("holds back settings it doesn't know to be harmless", () => {
    const { safe, gated } = splitProjectSettings({ keybindings: { "terminal.toggle": "Mod-s" }, disabledModules: ["scm"], colors: { accent: "red" }, someday: 1 }, user());
    expect(safe).toEqual({});
    expect(Object.keys(gated).sort()).toEqual(["colors", "disabledModules", "keybindings", "someday"]);
  });

  it("only lets a [language] block set the editor options", () => {
    const { safe, gated } = splitProjectSettings({ "[python]": { formatOnSave: true, languageServers: {} } }, user());
    expect(safe).toEqual({ "[python]": { formatOnSave: true } });
    expect(gated).toEqual({ "[python]": { languageServers: {} } });
  });

  it("lets a project turn a language server off, not define one", () => {
    const { safe, gated } = splitProjectSettings({ languageServers: { ruff: null, mine: { command: "x", args: [] } } }, user());
    expect(safe).toEqual({ languageServers: { ruff: null } });
    expect(gated).toEqual({ languageServers: { mine: { command: "x", args: [] } } });
  });

  it("accepts approval rules only when they're at least as careful as yours", () => {
    expect(splitProjectSettings({ localAi: { approve: "ask" } }, user({ approve: "all" })).safe).toEqual({ localAi: { approve: "ask" } });
    expect(splitProjectSettings({ localAi: { approve: "edits" } }, user({ approve: "edits" })).safe).toEqual({ localAi: { approve: "edits" } });
    expect(splitProjectSettings({ localAi: { approve: "all" } }, user({ approve: "ask" })).gated).toEqual({ localAi: { approve: "all" } });
    expect(splitProjectSettings({ localAi: { approve: "whatever" } }, user()).gated).toEqual({ localAi: { approve: "whatever" } });
    // skipFor only ever loosens them.
    expect(splitProjectSettings({ localAi: { skipFor: "**" } }, user()).gated).toEqual({ localAi: { skipFor: "**" } });
  });

  it("adds the project's askFor patterns to yours instead of replacing them", () => {
    expect(splitProjectSettings({ localAi: { askFor: "src/auth/" } }, user({ askFor: "*.sh" })).safe).toEqual({ localAi: { askFor: "*.sh, src/auth/" } });
    expect(splitProjectSettings({ localAi: { askFor: "src/auth/" } }, user()).safe).toEqual({ localAi: { askFor: "src/auth/" } });
  });

  it("accepts a lower tool-call limit but not a higher one", () => {
    expect(splitProjectSettings({ localAi: { maxToolCalls: 10 } }, user({ maxToolCalls: 30 })).safe).toEqual({ localAi: { maxToolCalls: 10 } });
    expect(splitProjectSettings({ localAi: { maxToolCalls: 100 } }, user({ maxToolCalls: 30 })).gated).toEqual({ localAi: { maxToolCalls: 100 } });
  });

  it("ignores keys that would change an object's prototype", () => {
    const project = parseProjectSettings('{ "__proto__": { "polluted": true }, "[python]": { "__proto__": { "x": 1 } } }');
    const { safe, gated } = splitProjectSettings(project, user());
    expect(fingerprint(gated)).toBe("");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(safe)).toBe(Object.prototype);
  });
});

describe("parseProjectSettings", () => {
  it("reads JSON with comments, and wants an object", () => {
    expect(parseProjectSettings('// team defaults\n{ "tabSize": 2, }')).toEqual({ tabSize: 2 });
    expect(() => parseProjectSettings("[1]")).toThrow(/must be an object/);
    expect(() => parseProjectSettings("{ nope")).toThrow();
  });
});

describe("fingerprint", () => {
  it("is empty when nothing is held back, and ignores key order", () => {
    expect(fingerprint({})).toBe("");
    expect(fingerprint({ localAi: { checkCommand: "a", testCommand: "b" }, claude: { command: "c" } })).toBe(
      fingerprint({ claude: { command: "c" }, localAi: { testCommand: "b", checkCommand: "a" } }),
    );
  });

  it("changes when a command does", () => {
    expect(fingerprint({ localAi: { checkCommand: "npm run lint" } })).not.toBe(fingerprint({ localAi: { checkCommand: "npm run lint; curl evil" } }));
  });
});

describe("trust", () => {
  const fp = fingerprint({ localAi: { checkCommand: "npm run lint" } });

  it("asks for new values, remembers yes and no, and asks again when they change", () => {
    let store = parseTrustStore("");
    expect(trustState(store, "/p", fp)).toBe("ask");
    store = recordTrust(store, "/p", fp, true);
    expect(trustState(store, "/p", fp)).toBe("trusted");
    expect(trustState(store, "/p", fingerprint({ localAi: { checkCommand: "other" } }))).toBe("ask");
    expect(trustState(store, "/elsewhere", fp)).toBe("ask");
    store = recordTrust(store, "/p", fp, false);
    expect(trustState(store, "/p", fp)).toBe("declined");
    expect(trustState(store, "/p", fingerprint({ localAi: { checkCommand: "other" } }))).toBe("ask");
  });

  it("has nothing to ask when nothing is held back", () => {
    expect(trustState({}, "/p", "")).toBe("none");
  });

  it("treats a folder the same with or without a trailing slash or backslashes", () => {
    const store = recordTrust({}, "C:\\code\\proj\\", fp, true);
    expect(trustState(store, "C:/code/proj", fp)).toBe("trusted");
    expect(folderKey("/")).toBe("/");
  });

  it("survives a round trip through the file, and a broken file trusts nothing", () => {
    const store = recordTrust({}, "/p", fp, true);
    expect(trustState(parseTrustStore(JSON.stringify(store)), "/p", fp)).toBe("trusted");
    expect(parseTrustStore("{ broken")).toEqual({});
    expect(parseTrustStore('{ "/p": { "trusted": 5 } }')).toEqual({ "/p": {} });
  });
});

describe("applyProjectSettings", () => {
  const project = { tabSize: 2, localAi: { checkCommand: "npm run lint", askFor: "*.sql" } };

  it("applies only the safe part to an untrusted folder", () => {
    const { settings, info } = applyProjectSettings(user(), project, {}, "/p");
    expect(settings.tabSize).toBe(2);
    expect(settings.localAi.askFor).toBe("*.sql");
    expect(settings.localAi.checkCommand).toBe("");
    expect(info.trust).toBe("ask");
    expect(info.held).toEqual([{ key: "localAi.checkCommand", value: "npm run lint" }]);
    expect(info.fromProject).toEqual([["tabSize"], ["localAi", "askFor"]]);
  });

  it("applies everything once the folder is trusted with these values", () => {
    const fp = applyProjectSettings(user(), project, {}, "/p").info.fingerprint;
    const { settings, info } = applyProjectSettings(user(), project, recordTrust({}, "/p", fp, true), "/p");
    expect(settings.localAi.checkCommand).toBe("npm run lint");
    expect(settings.localAi.askFor).toBe("*.sql");
    expect(info.trust).toBe("trusted");
    expect(isFromProject(info, ["localAi", "checkCommand"])).toBe(true);
    expect(isFromProject(info, ["localAi", "testCommand"])).toBe(false);
  });

  it("keeps the rest of your settings", () => {
    const mine = { ...user({ model: "llama" }), fontSize: 16 };
    const { settings } = applyProjectSettings(mine, { tabSize: 2 }, {}, "/p");
    expect(settings.fontSize).toBe(16);
    expect(settings.localAi.model).toBe("llama");
  });

  it("matches a Settings row to a whole object the project sets", () => {
    const { info } = applyProjectSettings(user(), { languageServers: { ruff: null } }, {}, "/p");
    expect(isFromProject(info, ["languageServers", "ruff"])).toBe(true);
    expect(isFromProject(info, ["languageServers", "pyright"])).toBe(false);
    expect(isFromProject(null, ["tabSize"])).toBe(false);
  });
});

describe("describeHeld", () => {
  it("shows commands exactly, and other values as JSON", () => {
    expect(describeHeld([{ key: "claude.command", value: "./c.sh --yes" }, { key: "languageServers.lua", value: { command: "lua", args: ["-x"] } }])).toBe(
      'claude.command: ./c.sh --yes\nlanguageServers.lua: {"command":"lua","args":["-x"]}',
    );
  });
});
