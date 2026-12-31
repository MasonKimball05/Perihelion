import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { follow, onwards, parseBookmarks } from "./bookmarks";

/** Where bookmarks on `lines` of a five-line file end up. */
function edit(lines: number[], from: number, to: number, insert = "", deleting = false) {
  const state = EditorState.create({ doc: "aa\nbb\ncc\n\nee" }); // lines start at 0, 3, 6, 9, 10
  const tr = state.update({ changes: { from, to, insert } });
  return follow(lines, state.doc, tr.changes, tr.state.doc, deleting);
}

describe("bookmarks", () => {
  it("move with their lines", () => {
    expect(edit([1, 3], 3, 3, "new\n")).toEqual([1, 4]);
    expect(edit([3], 6, 6, "\n")).toEqual([4]); // Enter at its start pushes it down
    expect(edit([3], 8, 8, "\n")).toEqual([3]); // and at its end doesn't
    expect(edit([3], 0, 6, "", true)).toEqual([1]);
  });
  it("go with a line you delete, not with its text", () => {
    expect(edit([2, 3], 3, 6, "", true)).toEqual([2]);
    expect(edit([2], 3, 5, "", true)).toEqual([2]);
    expect(edit([4], 9, 10, "", true)).toEqual([]);
    expect(edit([5], 9, 12, "", true)).toEqual([]);
  });
  it("stay when the file is replaced around them", () => {
    expect(edit([2, 5], 0, 12, "x\ny\nz")).toEqual([2, 3]);
  });
  it("are stepped through file by file, and round again", () => {
    const all = new Map([["/b", [2, 9]], ["/a", [5]]]);
    const next = (path: string, line: number, by: 1 | -1) => onwards(all, { path, line }, by).map((p) => p.path + p.line).join(" ");
    expect(next("/b", 2, 1)).toBe("/b9 /a5 /b2");
    expect(next("/b", 2, -1)).toBe("/a5 /b9 /b2");
    expect(next("/a", 9, 1)).toBe("/b2 /b9 /a5");
    expect(onwards(all, null, 1)[0]).toEqual({ path: "/a", line: 5 });
  });
  it("come back from a session file, without what isn't one", () => {
    expect([...parseBookmarks({ "/a": [3, 1, 3, 0, "2", 1.5], "/b": [], rel: [1], "/c": 4 })]).toEqual([["/a", [1, 3]]]);
    expect(parseBookmarks(undefined).size + parseBookmarks([1]).size).toBe(0);
  });
});
