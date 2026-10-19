import { describe, expect, it } from "vitest";
import { actionsFor, ago, arrangeTasks, duration, modeNote, taskGroup, visibleTasks, waiting, type Task } from "./api";
import { parseDiff } from "./AwayDiffTab";

const task = (status: Task["status"]): Task => ({ id: "1015-120000", project: "p", text: "t", status, rounds: [], changed: 0, created: "2026-10-15T12:00:00Z" });

describe("Away", () => {
  it("offers the buttons that make sense for each state", () => {
    expect(actionsFor(task("done"))).toEqual(["accept", "discard", "retry"]);
    expect(actionsFor(task("needs-you"))).toEqual(["accept", "discard", "retry"]);
    expect(actionsFor(task("running"))).toEqual(["cancel"]);
    expect(actionsFor(task("queued"))).toEqual(["cancel"]);
    expect(actionsFor(task("failed"))).toEqual(["retry", "delete"]);
    expect(actionsFor({ ...task("failed"), branch: "away/1017-132421" })).toEqual(["accept", "discard", "retry", "delete"]);
    expect(actionsFor(task("accepted"))).toEqual(["delete"]);
  });

  it("counts what's waiting for you", () => {
    expect(waiting([task("done"), task("needs-you"), task("running"), task("accepted")])).toBe(2);
  });

  it("explains the mode, including a missing idle reporter", () => {
    expect(modeNote({ mode: "off", idleMinutes: 20, idleSeconds: 5 })).toMatch(/Paused/);
    expect(modeNote({ mode: "idle", idleMinutes: 20, idleSeconds: null })).toMatch(/idle reporter isn't running/);
    expect(modeNote({ mode: "idle", idleMinutes: 20, idleSeconds: 1500 })).toMatch(/Idle for 25 min/);
    expect(modeNote({ mode: "off", idleMinutes: 20, idleSeconds: 5, stopped: "the local model couldn't run: boom" })).toMatch(/^Switched itself off: the local model couldn't run: boom\./);
  });

  it("formats durations", () => {
    expect(duration(42)).toBe("42 s");
    expect(duration(600)).toBe("10 min");
    expect(duration(3 * 3600 + 15 * 60)).toBe("3 h 15 min");
    expect(ago("2026-10-15T12:00:00Z", Date.parse("2026-10-15T12:05:00Z"))).toBe("5 min ago");
  });

  it("splits a diff by file", () => {
    const files = parseDiff(
      [
        "diff --git a/src/a.py b/src/a.py",
        "index 1..2 100644",
        "--- a/src/a.py",
        "+++ b/src/a.py",
        "@@ -1,2 +1,2 @@",
        " keep",
        "-old",
        "+new",
        "diff --git a/docs/new.md b/docs/new.md",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/docs/new.md",
        "@@ -0,0 +1 @@",
        "+hello",
        "",
      ].join("\n"),
    );
    expect(files.map((f) => [f.path, f.added, f.removed])).toEqual([
      ["src/a.py", 1, 1],
      ["docs/new.md", 1, 0],
    ]);
    expect(files[0].lines.map((l) => l.kind)).toEqual(["hunk", "ctx", "del", "add"]);
  });
});

describe("which tasks show, in what order", () => {
  const t = (id: string, status: Task["status"], created: string, extra: Partial<Task> = {}) =>
    ({ id, status, created, project: "P", branch: "", ...extra }) as Task;
  const tasks = [
    t("old-merged", "accepted", "2026-10-19T09:00:00Z"),
    t("queued-2", "queued", "2026-10-19T12:00:00Z"),
    t("ready", "done", "2026-10-19T10:00:00Z", { branch: "away/1" }),
    t("running", "running", "2026-10-19T11:30:00Z"),
    t("queued-1", "queued", "2026-10-19T11:00:00Z"),
    t("failed-kept", "failed", "2026-10-19T08:00:00Z", { branch: "away/2" }),
    t("failed-gone", "failed", "2026-10-19T13:00:00Z"),
    t("other", "needs-you", "2026-10-19T07:00:00Z", { project: "Q" }),
  ];

  it("puts what waits for you first, then the running task and the queue in run order, then the rest", () => {
    expect(arrangeTasks(tasks).map((x) => x.id)).toEqual(["ready", "failed-kept", "other", "running", "queued-1", "queued-2", "failed-gone", "old-merged"]);
  });

  it("a failure that left a branch waits for you; one that didn't is finished", () => {
    expect(taskGroup({ status: "failed", branch: "away/2" })).toBe("you");
    expect(taskGroup({ status: "failed", branch: "" })).toBe("finished");
  });

  it("filters by group and project, and counts every group", () => {
    const { tasks: shown, counts } = visibleTasks(tasks, "you", "P");
    expect(shown.map((x) => x.id)).toEqual(["ready", "failed-kept"]);
    expect(counts).toEqual({ you: 2, active: 3, finished: 2, all: 7 });
    expect(visibleTasks(tasks, "all", "").tasks).toHaveLength(8);
  });
});

