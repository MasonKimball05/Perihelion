import { describe, expect, it } from "vitest";
import { normalize } from "../../keys";
import { DEFAULT_SETTINGS, parseSettings, setSettingInText, SETTINGS_TEMPLATE } from "../../settings";
import { byGroup, getPath, isModified, matchesQuery, parseNumberList, sameBinding, SECTIONS, SETTINGS, settingMatches } from "./schema";

describe("settings screen schema", () => {
  it("every row points at a real setting in a real section", () => {
    for (const d of SETTINGS) {
      expect(getPath(DEFAULT_SETTINGS, d.path), d.path.join(".")).not.toBeUndefined();
      expect(SECTIONS.some((s) => s.id === d.section)).toBe(true);
      expect(d.label[0], "sentence case").toBe(d.label[0].toUpperCase());
      expect(d.label.slice(1), `${d.label} is sentence case`).toBe(d.label.slice(1).toLowerCase());
    }
  });

  it("keeps each group's settings together, so none is split over two cards", () => {
    for (const { id } of SECTIONS) {
      const titles = byGroup(SETTINGS.filter((d) => d.section === id)).map((g) => g.title);
      expect(new Set(titles).size, `${id}: ${titles.join(", ")}`).toBe(titles.length);
    }
  });

  it("knows what differs from the defaults, after a round trip through the file", () => {
    let text = SETTINGS_TEMPLATE;
    text = setSettingInText(text, ["terminal", "fontSize"], 15);
    text = setSettingInText(text, "rulers", [80]);
    const s = parseSettings(text);
    expect(isModified(s, ["terminal", "fontSize"])).toBe(true);
    expect(isModified(s, ["rulers"])).toBe(true);
    expect(isModified(s, ["terminal", "shell"])).toBe(false);
    expect(isModified(s, ["tabSize"])).toBe(false);
    // Reset = remove the key: back to the default.
    const reset = parseSettings(setSettingInText(text, ["terminal", "fontSize"], undefined));
    expect(isModified(reset, ["terminal", "fontSize"])).toBe(false);
  });

  it("searches labels, descriptions, keys and section names, word by word", () => {
    const find = (q: string) => SETTINGS.filter((d) => settingMatches(d, q)).map((d) => d.path.join("."));
    expect(find("tab size")).toContain("tabSize");
    expect(find("rulers")).toEqual(["rulers"]);
    expect(find("terminal font")).toEqual(["terminal.fontSize"]);
    expect(find("FONT")).toEqual(expect.arrayContaining(["fontFamily", "fontSize", "uiFontSize", "terminal.fontSize"]));
    expect(find("whitespace")).toEqual(["showWhitespace", "trimTrailingWhitespace"]);
    expect(find("zzz")).toEqual([]);
    expect(matchesQuery("go file", "Go to File…", "palette.files")).toBe(true);
  });

  it("parses ruler lists", () => {
    expect(parseNumberList("80, 100")).toEqual([80, 100]);
    expect(parseNumberList("80 120")).toEqual([80, 120]);
    expect(parseNumberList("")).toEqual([]);
    expect(parseNumberList("80, x")).toBeNull();
    expect(parseNumberList("-1")).toBeNull();
  });

  it("compares bindings, chords included", () => {
    const n = (k: string) => normalize(k, true);
    expect(sameBinding("Shift-Mod-p", "Mod-Shift-p", n)).toBe(true);
    expect(sameBinding("Mod-k Mod-t", "cmd-k cmd-t", n)).toBe(true);
    expect(sameBinding("Mod-k Mod-t", "Mod-k", n)).toBe(false);
    expect(sameBinding("", "", n)).toBe(false);
  });
});
