// The pure parts of moving files around: names, places and new files.

import { describe, expect, it } from "vitest";
import { canMoveInto, copyName, movedPath } from "./movedPath";
import { drop, NO_PLACES, step, visit, type Place } from "./places";
import { isUntitled, pathOnDisk, untitledPath } from "./untitled";
import { parseSession, serializeSession } from "../sessionData";
import { ownsKey } from "../commands";

describe("a file or folder that moved", () => {
  it("takes what's inside along, and nothing beside it", () => {
    expect(movedPath("/w/a.ts", "/w/a.ts", "/w/b.ts")).toBe("/w/b.ts");
    expect(movedPath("/w/ui/x/a.ts", "/w/ui", "/w/lib/ui")).toBe("/w/lib/ui/x/a.ts");
    expect(movedPath("/w/ui2/a.ts", "/w/ui", "/w/lib")).toBe("/w/ui2/a.ts");
  });

  it("can't go where it is, or into itself", () => {
    expect(canMoveInto("/w/ui", "/w/lib")).toBe(true);
    expect(canMoveInto("/w/ui/a.ts", "/w")).toBe(true);
    expect(canMoveInto("/w/ui", "/w")).toBe(false);
    expect(canMoveInto("/w/ui", "/w/ui")).toBe(false);
    expect(canMoveInto("/w/ui", "/w/ui/deep")).toBe(false);
    expect(canMoveInto("/w/ui", "/w/ui2")).toBe(true);
  });

  it("names a copy", () => {
    const name = (n: string, dir: boolean, ...taken: string[]) => copyName(n, dir, new Set([n, ...taken]));
    expect(name("notes.txt", false)).toBe("notes copy.txt");
    expect(name("notes.txt", false, "Notes Copy.txt")).toBe("notes copy 2.txt");
    expect(name("notes copy.txt", false, "notes.txt")).toBe("notes copy 2.txt");
    expect(name(".env", false)).toBe(".env copy");
    expect(name("v1.2", true)).toBe("v1.2 copy");
  });
});

describe("back and forward", () => {
  const at = (path: string, line = 1): Place => ({ path, line, col: 1 });
  const go = (...to: Place[]) => to.reduce(visit, NO_PLACES);

  it("counts jumps, not steps", () => {
    const p = go(at("a", 1), at("a", 5), at("a", 9), at("a", 40), at("b"));
    expect(p.list).toEqual([at("a", 9), at("a", 40), at("b")]);
    expect(step(p, 1)).toBeNull();
    const back = step(p, -1)!;
    expect(back.list[back.at]).toEqual(at("a", 40));
  });

  it("forgets what was ahead once you go somewhere else", () => {
    const back = step(step(go(at("a"), at("b"), at("c")), -1)!, -1)!;
    expect(visit(back, at("d")).list).toEqual([at("a"), at("d")]);
    // Arriving where Go Back went isn't somewhere else.
    expect(visit(back, at("a", 2)).list).toEqual([at("a", 2), at("b"), at("c")]);
  });

  it("keeps your place when one is taken out", () => {
    const p = { ...go(at("a"), at("b"), at("c")), at: 1 };
    expect(drop(p, 0)).toEqual({ list: [at("b"), at("c")], at: 0 });
    expect(drop(p, 2)).toEqual({ list: [at("a"), at("b")], at: 1 });
  });

  it("keeps the last hundred", () => {
    const p = go(...Array.from({ length: 150 }, (_, i) => at(`f${i}`)));
    expect([p.list.length, p.at, p.list[0].path]).toEqual([100, 99, "f50"]);
  });
});

describe("files not saved yet", () => {
  it("get the first free number, whichever window made them", () => {
    const one = untitledPath([], "k");
    expect(one).toBe("untitled:k/Untitled-1");
    expect(untitledPath([one, "untitled:q/Untitled-3", "/w/Untitled-2"], "z")).toBe("untitled:z/Untitled-2");
    expect([isUntitled(one), isUntitled("/w/Untitled-2"), isUntitled(null)]).toEqual([true, false, false]);
  });

  it("have no path on disk", () => {
    expect(pathOnDisk({ kind: "file", path: "/w/a" })).toBe("/w/a");
    expect(pathOnDisk({ kind: "file", path: "untitled:k/Untitled-1" })).toBeNull();
    expect(pathOnDisk({ kind: "view" })).toBeNull();
  });
});

describe("sessions", () => {
  it("bring back files from a Windows drive, and leave unsaved new files to their backups", () => {
    const tab = (id: string, path: string) => ({ id, kind: "file" as const, path, title: id, dirty: false, readOnly: false });
    const tabs = [tab("a", "C:/w/a.ts"), tab("b", "/w/b.ts"), tab("n", "untitled:k/Untitled-1")];
    const state = { tabs, groups: [{ id: "g", tabs: ["a", "b", "n"], active: "a", size: 1 }], activeGroup: "g", sidebar: "explorer", sidebarVisible: true, panel: "terminal", panelVisible: false };
    const saved = serializeSession(state as never, "C:/w", () => undefined, [], 0);
    const back = parseSession(JSON.stringify(saved), "C:/w");
    expect(back?.groups.flatMap((g) => g.tabs.map((t) => (t.kind === "file" ? t.path : null)))).toEqual(["C:/w/a.ts", "/w/b.ts"]);
  });
});

it("a row keeps the keys it names", () => {
  const row = { dataset: { keys: "F2 Mod-Backspace" } } as unknown as HTMLElement;
  expect([ownsKey(row, "F2"), ownsKey(row, "F3"), ownsKey({} as Element, "F2"), ownsKey(null, "F2")]).toEqual([true, false, false, false]);
});
