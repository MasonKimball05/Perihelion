import { describe, expect, it } from "vitest";
import { isProjectFolder, readProjectFile, renameKeys, themeNow } from "./oldName";
import { findTheme } from "./themes";
import { parseSettings } from "./settings";

function storage(start: Record<string, string>) {
  const m = new Map(Object.entries(start));
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    all: () => Object.fromEntries(m),
  };
}

describe("what Loom left behind", () => {
  it("renames every stored key once, and leaves the rest alone", () => {
    const s = storage({ "loom.recentFolders": "[1]", "loom.breakpoints:/a/loom.x": "{}", "loom.outline": "open", "perihelion.outline": "closed", "kl.width": "3", loomish: "1" });
    renameKeys(s);
    const after = { "perihelion.recentFolders": "[1]", "perihelion.breakpoints:/a/loom.x": "{}", "perihelion.outline": "closed", "kl.width": "3", loomish: "1" };
    expect(s.all()).toEqual(after);
    renameKeys(s);
    expect(s.all()).toEqual(after);
  });

  it("finds the default themes by their old names", () => {
    expect([themeNow("Loom Dark"), themeNow("Loom Light"), themeNow("Nord")]).toEqual(["Perihelion Dark", "Perihelion Light", "Nord"]);
    expect(findTheme("Loom Light").name).toBe("Perihelion Light");
    expect(parseSettings('{ "theme": "Loom Light" }').theme).toBe("Perihelion Light");
  });

  it("reads a project's file from .perihelion, else .loom, else not at all", async () => {
    const files: Record<string, string> = { "/p/.loom/run.json": "old" };
    const read = async (path: string) => {
      if (!(path in files)) throw new Error("not found");
      return { text: files[path] };
    };
    expect(await readProjectFile("/p", "run.json", read)).toEqual({ path: "/p/.loom/run.json", label: ".loom/run.json", text: "old" });
    files["/p/.perihelion/run.json"] = "new";
    expect((await readProjectFile("/p", "run.json", read))?.text).toBe("new");
    expect(await readProjectFile("/q", "run.json", read)).toBeNull();
    expect([".loom", ".perihelion", ".git"].map(isProjectFolder)).toEqual([true, true, false]);
  });
});
