import { describe, expect, it } from "vitest";
import { between, copyInto, movesInto, nameOf, topMost } from "./selection";

describe("several files in the explorer", () => {
  it("leaves out what's inside a picked folder", () => {
    expect(topMost(["/p/a", "/p/a/x.ts", "/p/ab.ts"])).toEqual(["/p/a", "/p/ab.ts"]);
  });
  it("picks a range either way", () => {
    const rows = ["/1", "/2", "/3", "/4"];
    expect(between(rows, "/3", "/1")).toEqual(["/1", "/2", "/3"]);
    expect(between(rows, "/2", "/4")).toEqual(["/2", "/3", "/4"]);
    expect(between(rows, "/gone", "/4")).toEqual(["/4"]);
    expect(between(rows, null, "/2")).toEqual(["/2"]);
  });
  it("moves what can move", () => {
    expect(movesInto(["/p/a.ts", "/p/lib/b.ts"], "/p/lib")).toEqual([{ from: "/p/a.ts", to: "/p/lib/a.ts" }]);
    expect(movesInto(["/p/lib", "/p/a.ts"], "/p/lib/in")).toBeNull();
    expect(movesInto(["/p/a.ts"], "/p")).toBeNull();
  });
  it("never copies a folder into itself", () => {
    expect(copyInto(["/p/lib"], "/p/lib")).toBe("/p");
    expect(copyInto(["/p/lib"], "/p/lib/in")).toBeNull();
    expect(copyInto(["/p/lib", "/p/a.ts"], "/p/lib")).toBeNull();
    expect(copyInto(["/p/a.ts"], "/p/lib")).toBe("/p/lib");
    expect(copyInto(["/p/lib"], "/p/library")).toBe("/p/library");
  });
  it("names them", () => {
    expect(nameOf(["/p/a.ts"])).toBe("a.ts");
    expect(nameOf(["/a", "/b"])).toBe("2 items");
  });
});
