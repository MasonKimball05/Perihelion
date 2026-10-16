// Every task's grader, checked against known answers (no model needed):
// solutions/good must pass and every solutions/bad-* must fail. Most tasks
// have a bad-nothing (no changes, "Done."), so doing nothing never passes.

import { describe, expect, it } from "vitest";
import { applySolution, grade, loadTasks, removeRepo, scratchRepo, solutions } from "./lib";

describe("benchmark graders", () => {
  for (const task of loadTasks()) {
    describe(task.id, () => {
      it("has a good answer and at least one bad one", () => {
        const s = solutions(task);
        expect(s).toContain("good");
        expect(s.some((n) => n.startsWith("bad-"))).toBe(true);
      });
      for (const name of solutions(task)) {
        it(`${name} ${name === "good" ? "passes" : "fails"}`, async () => {
          const dir = scratchRepo(task);
          try {
            const reply = applySolution(task, name, dir);
            const g = await grade(task, dir, reply);
            const failed = g.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail ?? ""}`);
            if (name === "good") expect(failed).toEqual([]);
            else expect(g.pass, `${name} should fail but passed every check`).toBe(false);
          } finally {
            removeRepo(dir);
          }
        });
      }
    });
  }
});
