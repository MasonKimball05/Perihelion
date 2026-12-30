import { describe, expect, it } from "vitest";
import { forShell, isSubmitKey, normalize, terminalKey } from "./keys";

const sources = import.meta.glob<string>("./**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
const files = Object.entries(sources)
  .map(([name, text]) => ({ name: name.slice(2), lines: text.split(/\r?\n/) }))
  .filter((f) => !/\.test\.tsx?$/.test(f.name));

describe("keys on Windows", () => {
  it("shows no Mac key symbols: text goes through displayBinding, keyText or withKey", () => {
    const mac = files
      .filter((f) => f.name !== "keys.ts")
      .flatMap((f) => f.lines.filter((l) => /[⌘⌥⇧⌃]/u.test(l) && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).map((l) => `${f.name}: ${l.trim()}`))
      // After code, a comment may have them.
      .filter((l) => /[⌘⌥⇧⌃]/u.test(l.replace(/\s\/\/ .*$/, "").replace(/\/\*.*?\*\//g, "")));
    expect(mac).toEqual([]);
  });

  it("binds no two commands to one key once Ctrl and ⌘ are the same", () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const f of files)
      for (const l of f.lines) {
        const m = /id: "([\w.]+)".*\bkey: "([^"]+)"/.exec(l);
        if (!m || !l.includes("registerCommand")) continue;
        const k = normalize(m[2], false);
        const other = seen.get(k);
        if (other && other !== m[1]) twice.push(`${k}: ${other}, ${m[1]}`);
        seen.set(k, m[1]);
      }
    expect(twice).toEqual([]);
  });

  it("leaves the shell its own Ctrl keys in a terminal, and Perihelion the rest", () => {
    for (const k of ["Mod-c", "Mod-r", "Mod-w", "Mod-l", "Mod-[", "Mod- ", "Mod-Shift-v"]) expect(forShell(k, false), k).toBe(true);
    for (const k of ["Mod-Shift-p", "Mod-`", "Mod-,", "Mod-Tab", "F5", "Mod-Alt-r"]) expect(forShell(k, false), k).toBe(false);
    expect(forShell("Mod-r", true)).toBe(false);
  });

  it("copies and pastes in a terminal without losing Ctrl+C", () => {
    expect(terminalKey("Mod-c", false, false)).toBe("shell");
    expect(terminalKey("Mod-c", true, false)).toBe("copy");
    expect(terminalKey("Mod-v", false, false)).toBe("page");
    expect(terminalKey("Ctrl-c", true, true)).toBe("shell");
    expect(terminalKey("Mod-c", true, true)).toBe("page");
  });

  it("sends a form with Ctrl+Enter", () => {
    const e = (metaKey: boolean, ctrlKey: boolean) => ({ key: "Enter", metaKey, ctrlKey });
    expect([isSubmitKey(e(false, true), false), isSubmitKey(e(true, false), true), isSubmitKey(e(false, true), true)]).toEqual([true, true, false]);
  });
});
