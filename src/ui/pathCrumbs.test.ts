import { describe, expect, it } from "vitest";
import { pathCrumbs } from "./pathCrumbs";

const short = (root: string | null, path: string) => pathCrumbs(root, path).map((c) => [c.name, c.parent]);

describe("the path above the editor", () => {
  it("starts at the open folder", () => {
    expect(short("/w/app/", "/w/app/src/a.ts")).toEqual([["src", "/w/app"], ["a.ts", "/w/app/src"]]);
    expect(pathCrumbs("/w/app", "/w/app/src/a.ts")[1].path).toBe("/w/app/src/a.ts");
    expect(short("homebase://perihelion", "homebase://perihelion/src/a.ts")).toEqual([["src", "homebase://perihelion"], ["a.ts", "homebase://perihelion/src"]]);
  });
  it("starts at the top for a file outside it", () => {
    expect(short("/w/app", "/w/application/a.ts")).toEqual([["w", "/"], ["application", "/w"], ["a.ts", "/w/application"]]);
    expect(short(null, "C:/Users/a.ts")).toEqual([["Users", "C:/"], ["a.ts", "C:/Users"]]);
  });
});
