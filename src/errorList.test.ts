import { describe, expect, it } from "vitest";
import { byFile, errorList, firstInside, respell, setErrorList, stepIndex, type ErrorItem } from "./errorList";

const item = (path: string, line = 1, kind: ErrorItem["kind"] = "error"): ErrorItem => ({ path, line, col: null, message: "", kind });

describe("the error list from another app", () => {
  it("spells paths the way the folder was opened, and leaves others alone", () => {
    const got = respell([item("/real/app/a.py"), item("/real/app2/b.py")], "/real/app", "/link/app");
    expect(got.map((i) => i.path)).toEqual(["/link/app/a.py", "/real/app2/b.py"]);
  });
  it("groups by file in the order they came, and steps in that order", () => {
    const items = [item("/a", 1), item("/b", 2), item("/a", 3)];
    expect(byFile(items).map((f) => [f.path, f.items.map((i) => i.line)])).toEqual([["/a", [1, 3]], ["/b", [2]]]);
    setErrorList({ title: "", items }, "/");
    expect(errorList()?.items.map((i) => i.line)).toEqual([1, 3, 2]);
  });
  it("wraps at both ends", () => {
    expect([stepIndex(-1, 1, 3), stepIndex(-1, -1, 3), stepIndex(2, 1, 3), stepIndex(0, -1, 3), stepIndex(0, 1, 1)]).toEqual([0, 2, 0, 2, 0]);
  });
  it("starts at the first error in the folder, not at a warning or a library's file", () => {
    const items = [item("/lib/x.py"), item("/w/a.py", 1, "warning"), item("/w/b.py")];
    expect(firstInside(items, "/w")).toBe(2);
    expect(firstInside(items.slice(0, 2), "/w")).toBe(1);
    expect(firstInside(items, "/other")).toBe(-1);
  });
});
