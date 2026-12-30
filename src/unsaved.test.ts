import { describe, expect, it } from "vitest";
import { unsavedNames } from "./unsaved";

const tab = (path: string, dirty: boolean) => ({ id: path + dirty, kind: "file" as const, path, title: path.slice(path.lastIndexOf("/") + 1), dirty, readOnly: false });

describe("unsaved files", () => {
  it("counts a file once however many groups show it, and same-named files separately", () => {
    const tabs = [tab("/a/x.ts", true), { ...tab("/a/x.ts", true), id: "again" }, tab("/b/x.ts", true), tab("/c.ts", false)];
    expect(unsavedNames(tabs)).toEqual(["x.ts", "x.ts"]);
  });
});
