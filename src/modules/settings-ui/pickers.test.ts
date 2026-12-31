import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../settings";
import { THEMES } from "../../themes";
import { COLOR_GROUPS, forPicker, fromPicker } from "./colors";
import { fontNames, installedFonts, withFont } from "./fonts";
import { joinArgs, nameProblem, splitArgs, splitList } from "./serverText";

describe("fonts", () => {
  it("are installed when they change the text's width", () => {
    // Here only Hack is; Menlo is what "monospace" means, so it only shows against serif.
    const width = (f: string) => (f.startsWith('"Hack"') ? 70 : f.startsWith('"Menlo"') || f === "monospace" || f.endsWith(" monospace") ? 60 : f.endsWith("sans-serif") ? 50 : 40);
    expect(installedFonts(["Hack", "Menlo", "Nope"], width)).toEqual(["Hack", "Menlo"]);
  });
  it("go in front of the list, with the usual ones behind them", () => {
    const once = withFont(DEFAULT_SETTINGS.fontFamily, "Fira Code");
    expect(once).toBe('"Fira Code", "SF Mono", Menlo, monospace');
    expect(withFont(once, "Hack")).toBe('Hack, "SF Mono", Menlo, monospace');
    expect(withFont(once, "Menlo")).toBe('Menlo, "SF Mono", monospace');
    expect(fontNames(once)[0]).toBe("Fira Code");
  });
});

describe("colors", () => {
  it("names every color of a theme once, and shows them all", () => {
    const named = COLOR_GROUPS.flatMap((g) => g.colors.map(([k]) => k));
    expect([...named].sort()).toEqual(Object.keys(THEMES[0].colors).sort());
    for (const t of THEMES) for (const k of named) expect(forPicker(t.colors[k]), `${t.name} ${k} ${t.colors[k]}`).toMatch(/^#[0-9a-f]{6}$/);
  });
  it("keep how see-through they were", () => {
    expect(forPicker("#ABC")).toBe("#aabbcc");
    expect(forPicker("rgb(1,2,3)")).toBeNull();
    expect(fromPicker("#112233", "#aabbcc80")).toBe("#11223380");
    expect(fromPicker("#112233", "#abc8")).toBe("#11223388");
    expect(fromPicker("#112233", "#abc")).toBe("#112233");
  });
});

describe("a language server's text", () => {
  it("splits and joins arguments the same way", () => {
    for (const args of [["--stdio"], ["-c", "a b", ""], ['say "hi"', "C:\\x y"], []]) expect(splitArgs(joinArgs(args))).toEqual(args);
    expect(splitArgs("  --a   'b c' d\"e f\" ")).toEqual(["--a", "b c", "de f"]);
    expect(splitList("lua, luau  lua")).toEqual(["lua", "luau"]);
    expect(nameProblem("python", ["python"])).toBeTruthy();
    expect(nameProblem("my server", [])).toBeTruthy();
    expect(nameProblem("lua", ["python"])).toBeNull();
  });
});
