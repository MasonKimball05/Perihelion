import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "../../history";
import { groupRecent, undoPlan } from "./plan";
import { when } from "./HistoryTab";

const e = (t: number, path: string, hash: string, source: string, tag = "", label = ""): HistoryEntry => ({ t, path, hash, source, tag, label, size: 1 });

// Newest first, as history_list returns them.
const history: HistoryEntry[] = [
  e(9, "a.py", "a3", "save"),
  e(8, "b.py", "b2", "local-ai", "c1:2", "Fix the total"),
  e(7, "a.py", "a2", "local-ai", "c1:2", "Fix the total"),
  e(6, "new.py", "n1", "local-ai", "c1:2", "Fix the total"),
  e(5, "new.py", "", "before"),
  e(4, "a.py", "a1b", "local-ai", "c1:1", "Rename"),
  e(3, "a.py", "a1", "save"),
  e(2, "b.py", "b1", "save"),
];

describe("Local History undo", () => {
  it("puts each file back to just before a message's first change", () => {
    const plan = undoPlan(history, (x) => x.tag === "c1:2");
    expect(plan).toEqual([
      { path: "a.py", restore: "a1b", left: "a2", count: 1 },
      { path: "b.py", restore: "b1", left: "b2", count: 1 },
      // Created by that message: undoing it means the file goes.
      { path: "new.py", restore: "", left: "n1", count: 1 },
    ]);
  });

  it("goes back past several changes to the earliest one picked", () => {
    const plan = undoPlan(history, (x) => x.source === "local-ai" && x.t >= 4);
    expect(plan.find((s) => s.path === "a.py")).toEqual({ path: "a.py", restore: "a1", left: "a2", count: 2 });
  });

  it("leaves out files with nothing to go back to", () => {
    expect(undoPlan([e(1, "x.py", "x1", "local-ai", "t")], (x) => x.tag === "t")).toEqual([]);
  });

  it("groups a message's edits into one row, and hides the starting points", () => {
    const groups = groupRecent(history);
    expect(groups.map((g) => [g.source, g.entries.length])).toEqual([
      ["save", 1],
      ["local-ai", 3],
      ["local-ai", 1],
      ["save", 1],
      ["save", 1],
    ]);
  });

  it("says when, plainly", () => {
    const now = new Date(2026, 9, 15, 15, 0).getTime();
    expect(when(now - 30_000, now)).toMatch(/just now/);
    expect(when(now - 5 * 60_000, now)).toMatch(/5 min ago/);
    expect(when(now - 3 * 24 * 3600_000, now)).toMatch(/Oct 12/);
  });
});
