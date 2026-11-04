// Tests for the UI half of partial staging and the rebase editor's plan
// logic. The patch builder itself is in Rust (src-tauri/src/hunks.rs) and is
// tested there against real repositories.

import { describe, expect, it } from "vitest";
import { ChangeSet, EditorSelection, Text } from "@codemirror/state";
import { Chunk } from "@codemirror/merge";
import { chunkLines, chunkSelection, fingerprint, hasRealSelection, selectedLines } from "./hunks";
import { mapChunk, revertText } from "./changeGutter";
import { combinedMessage, groupHead, hasSquash, problem, rewritesPushed, toSteps, unchanged, type PlanCommit, type RebaseAction, type Row } from "./RebaseEditor";

const doc = (s: string) => Text.of(s.split("\n"));

describe("fingerprint", () => {
  it("matches the Rust implementation byte for byte", () => {
    // Same values as hunks::tests::fingerprint_matches_the_typescript_one.
    expect(fingerprint("", "")).toBe("7a0b824e");
    expect(fingerprint("héllo\r\n", "wörld")).toBe("d4f1a87a");
    expect(fingerprint("ab", "")).not.toBe(fingerprint("a", "b"));
  });
});

describe("chunk → line ranges", () => {
  it("covers modified, added and deleted lines", () => {
    const a = doc("1\n2\n3\n4\n5\n");
    const b = doc("1\nTWO\n3\n4\n5\nsix\n");
    const chunks = Chunk.build(a, b);
    expect(chunks.length).toBe(2);
    expect(chunkSelection(chunks[0], a, b)).toEqual({ old: [[2, 2]], new: [[2, 2]], whole: true });
    // A pure insertion has no old lines.
    expect(chunkSelection(chunks[1], a, b)).toEqual({ old: [], new: [[6, 6]], whole: true });
    const del = Chunk.build(b, a);
    expect(chunkSelection(del[1], b, a).new).toEqual([]);
    expect(chunkSelection(del[1], b, a).old).toEqual([[6, 6]]);
  });

  it("handles chunks that run past the end of the document", () => {
    const a = doc("a\nb");
    const b = doc("a\nb\nc");
    const [c] = Chunk.build(a, b);
    expect(c.toB).toBeGreaterThan(b.length);
    const r = chunkLines(b, c.fromB, c.toB)!;
    expect(r[1]).toBe(3);
    expect(chunkLines(b, 4, 4)).toBeNull();
  });
});

describe("selected lines", () => {
  const d = doc("one\ntwo\nthree\nfour");
  it("maps ranges to 1-based lines, not counting a range that ends at a line start", () => {
    const line = (n: number) => d.line(n);
    expect(selectedLines(d, [EditorSelection.range(line(2).from, line(3).to)])).toEqual([[2, 3]]);
    expect(selectedLines(d, [EditorSelection.range(line(2).from, line(3).from)])).toEqual([[2, 2]]);
    expect(selectedLines(d, [EditorSelection.cursor(line(4).from + 1)])).toEqual([[4, 4]]);
    expect(hasRealSelection([EditorSelection.cursor(3)])).toBe(false);
    expect(hasRealSelection([EditorSelection.cursor(3), EditorSelection.range(0, 2)])).toBe(true);
  });
});

describe("revert a change in the editor", () => {
  const apply = (aText: string, bText: string) => {
    const a = doc(aText);
    let b = doc(bText);
    for (const c of [...Chunk.build(a, b)].reverse()) {
      b = b.replace(c.fromB, Math.min(c.toB, b.length), Text.of(revertText(a, c, b).split("\n")));
    }
    return b.toString();
  };
  it("puts the staged lines back, wherever the chunk is", () => {
    expect(apply("1\n2\n3\n", "1\nTWO\n3\n")).toBe("1\n2\n3\n");
    expect(apply("1\n2\n3\n", "1\n3\n")).toBe("1\n2\n3\n");
    expect(apply("1\n2\n3\n", "0\n1\n2\n3\n")).toBe("1\n2\n3\n");
    expect(apply("1\n2\n3", "1\n2\n3\n4")).toBe("1\n2\n3");
    expect(apply("1\n2\n3", "1\n2\nthree")).toBe("1\n2\n3");
    expect(apply("a\nb\nc\nd\ne\nf\ng\nh", "a\nB\nc\nd\ne\nf\nG\nh")).toBe("a\nb\nc\nd\ne\nf\ng\nh");
  });
});

describe("rebase plan", () => {
  const commit = (n: number, pushed = false): PlanCommit => ({ sha: `${n}`.repeat(40).slice(0, 40), short: `c${n}`, author: "T", date: 0, subject: `s${n}`, message: `m${n}`, pushed });
  const original = [commit(1, true), commit(2, true), commit(3), commit(4)];
  const rows = (actions: RebaseAction[], order = [0, 1, 2, 3]): Row[] => order.map((i, k) => ({ commit: original[i], action: actions[k], message: null }));

  it("groups squashes and fixups under the commit above", () => {
    const r = rows(["pick", "squash", "drop", "fixup"]);
    expect(groupHead(r, 1)).toBe(0);
    expect(groupHead(r, 3)).toBe(0);
    expect(hasSquash(r, 0)).toBe(true);
    expect(combinedMessage(r, 0)).toBe("m1\n\nm2");
    expect(hasSquash(rows(["pick", "fixup", "pick", "pick"]), 0)).toBe(false);
  });

  it("builds the steps Rust runs", () => {
    const r = rows(["pick", "squash", "reword", "drop"]);
    r[2].message = "new";
    expect(toSteps(r).map((s) => [s.action, s.message])).toEqual([
      ["pick", "m1\n\nm2"],
      ["squash", null],
      ["reword", "new"],
      ["drop", null],
    ]);
    r[0].message = "edited";
    expect(toSteps(r)[0].message).toBe("edited");
  });

  it("finds problems and no-ops", () => {
    expect(problem(rows(["fixup", "pick", "pick", "pick"]))).toMatch(/first kept/);
    expect(problem(rows(["drop", "squash", "pick", "pick"]))).toMatch(/first kept/);
    const r = rows(["pick", "reword", "pick", "pick"]);
    r[1].message = "  ";
    expect(problem(r)).toMatch(/message/);
    expect(problem(rows(["pick", "pick", "squash", "pick"]))).toBeNull();
    expect(unchanged(rows(["pick", "pick", "pick", "pick"]), original)).toBe(true);
    expect(unchanged(rows(["pick", "pick", "pick", "pick"], [0, 1, 3, 2]), original)).toBe(false);
  });

  it("warns only when a pushed commit would be rewritten", () => {
    expect(rewritesPushed(rows(["pick", "pick", "pick", "pick"], [0, 1, 3, 2]), original)).toBe(false);
    expect(rewritesPushed(rows(["pick", "pick", "squash", "pick"]), original)).toBe(false);
    expect(rewritesPushed(rows(["pick", "fixup", "pick", "pick"]), original)).toBe(true);
    expect(rewritesPushed(rows(["pick", "pick", "pick", "pick"], [1, 0, 2, 3]), original)).toBe(true);
  });
});

describe("mapChunk", () => {
  // @codemirror/merge ends a chunk through the last line one past the end.
  const before = doc("a\nb\nnew");
  const [chunk] = Chunk.build(doc("a\nb"), before);

  it("moves a chunk that runs to the end of the file without throwing", () => {
    expect(chunk.toB).toBe(before.length + 1);
    const typed = ChangeSet.of({ from: before.length, insert: "!" }, before.length);
    const moved = mapChunk(chunk, typed);
    expect(moved.fromB).toBe(chunk.fromB);
    expect(moved.toB).toBe(before.length + 2);
  });

  it("shifts a chunk when text is typed above it", () => {
    const typed = ChangeSet.of({ from: 0, insert: "xx" }, before.length);
    const moved = mapChunk(chunk, typed);
    expect([moved.fromB, moved.toB]).toEqual([chunk.fromB + 2, chunk.toB + 2]);
  });
});
