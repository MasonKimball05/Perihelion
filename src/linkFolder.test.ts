import { describe, expect, it } from "vitest";
import { folderForLink, type Link } from "./linkFolder";

const file = (path: string, folder: string): Link => ({ path, folder, isDir: false, line: 1, col: null, errors: null, error: null });
const dir = (path: string): Link => ({ path, folder: path, isDir: true, line: null, col: null, errors: null, error: null });
const same = (p: string) => ({ shown: p, real: p });

describe("folderForLink", () => {
  it("prefers the closest folder you've had open", () => {
    const got = folderForLink(file("/w/app/api/a.py", "/w/app"), [same("/w"), same("/w/app/api"), same("/w/app")]);
    expect(got).toEqual({ folder: "/w/app/api", path: "/w/app/api/a.py", known: true });
  });
  it("spells the path the way you opened the folder", () => {
    const got = folderForLink(file("/real/app/a.py", "/real/app"), [{ shown: "/link/app", real: "/real/app" }]);
    expect(got).toEqual({ folder: "/link/app", path: "/link/app/a.py", known: true });
  });
  it("doesn't take a folder whose name only starts the same", () => {
    expect(folderForLink(file("/w/app-evil/a.py", "/w/app-evil"), [same("/w/app")])).toEqual({ folder: "/w/app-evil", path: "/w/app-evil/a.py", known: false });
  });
  it("wants the same folder for a folder link, not one around it", () => {
    expect(folderForLink(dir("/w/app/sub"), [same("/w/app")]).known).toBe(false);
    expect(folderForLink(dir("/w/app"), [same("/w/app")]).known).toBe(true);
  });
});
