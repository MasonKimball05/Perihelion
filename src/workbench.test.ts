// Unit tests for editor groups (the tab/group reducers) and session
// serialisation. Run with `npm run test:ui`.

import { describe, expect, it } from "vitest";
import { minimalChange, moveTab, reconcile, replaceTab, resizePair, splitAfter, type EditorGroup, type GroupSlice } from "./editor/groups";
import { parseSession, serializeSession, sessionToState, type Position } from "./sessionData";
import { getState, update, type State, type Tab } from "./store";

const file = (id: string, path = `/ws/${id}.py`): Tab => ({ id, kind: "file", path, title: id, dirty: false, readOnly: false });
const g = (id: string, tabs: string[], active: string | null = tabs[0] ?? null, size = 1): EditorGroup => ({ id, tabs, active, size });
const slice = (tabs: string[], groups: EditorGroup[], activeGroup: string, active: string | null = null): GroupSlice => ({
  tabs: tabs.map((id) => ({ id })),
  groups,
  activeGroup,
  active,
});

describe("editor groups: reconcile", () => {
  it("puts new tabs in the active group and focuses them", () => {
    const prev = slice(["a"], [g("g1", ["a"]), g("g2", ["b"])], "g2");
    const r = reconcile(prev, { ...prev, tabs: [{ id: "a" }, { id: "b" }, { id: "c" }], active: "c" }, true);
    expect(r.groups.map((x) => x.tabs)).toEqual([["a"], ["b", "c"]]);
    expect(r.activeGroup).toBe("g2");
    expect(r.active).toBe("c");
  });

  it("closing a tab activates its right neighbour, else its left", () => {
    const prev = slice(["a", "b", "c"], [g("g1", ["a", "b", "c"], "b")], "g1", "b");
    let r = reconcile(prev, { ...prev, tabs: [{ id: "a" }, { id: "c" }] }, false);
    expect(r.groups[0]).toMatchObject({ tabs: ["a", "c"], active: "c" });
    const prev2 = slice(["a", "b", "c"], [g("g1", ["a", "b", "c"], "c")], "g1", "c");
    r = reconcile(prev2, { ...prev2, tabs: [{ id: "a" }, { id: "b" }] }, false);
    expect(r.active).toBe("b");
  });

  it("closing an inactive tab leaves the active one alone", () => {
    const prev = slice(["a", "b"], [g("g1", ["a", "b"], "b")], "g1", "b");
    const r = reconcile(prev, { ...prev, tabs: [{ id: "b" }] }, false);
    expect(r.active).toBe("b");
  });

  it("keeps pinned tabs in front, in their own order", () => {
    const prev = slice(["a", "b", "c"], [g("g1", ["a", "b", "c"], "a")], "g1", "a");
    const r = reconcile(prev, { ...prev, tabs: [{ id: "a" }, { id: "b", pinned: true }, { id: "c", pinned: true }] }, false);
    expect(r.groups[0]).toMatchObject({ tabs: ["b", "c", "a"], active: "a" });
  });

  it("a pinned tab is pinned again when the folder opens", () => {
    const s = { ...getState(), tabs: [{ ...file("a"), pinned: true }, file("b")] as Tab[], groups: [g("g1", ["a", "b"], "b")], activeGroup: "g1" };
    const saved = parseSession(JSON.stringify(serializeSession(s, "/ws", () => undefined)), "/ws")!;
    let n = 0;
    expect(sessionToState(saved, () => `n${n++}`, () => "g9").patch.tabs?.map((t) => !!t.pinned)).toEqual([true, false]);
  });

  it("removes an emptied group and focuses its neighbour", () => {
    const prev = slice(["a", "b", "c"], [g("g1", ["a"]), g("g2", ["b"]), g("g3", ["c"])], "g2", "b");
    const r = reconcile(prev, { ...prev, tabs: [{ id: "a" }, { id: "c" }] }, false);
    expect(r.groups.map((x) => x.id)).toEqual(["g1", "g3"]);
    expect(r.activeGroup).toBe("g1"); // the group to its left, like VS Code
    expect(r.active).toBe("a");
  });

  it("keeps one empty group when every tab closes", () => {
    const prev = slice(["a", "b"], [g("g1", ["a"]), g("g2", ["b"])], "g2", "b");
    const r = reconcile(prev, { ...prev, tabs: [] }, false);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].tabs).toEqual([]);
    expect(r.active).toBeNull();
  });

  it("setting active to a tab in another group focuses that group", () => {
    const prev = slice(["a", "b", "c"], [g("g1", ["a", "b"], "a"), g("g2", ["c"])], "g2", "c");
    const r = reconcile(prev, { ...prev, active: "b" }, true);
    expect(r.activeGroup).toBe("g1");
    expect(r.groups[0].active).toBe("b");
    expect(r.active).toBe("b");
  });

  it("returns the same groups array when nothing changed (no needless re-renders)", () => {
    const prev = slice(["a"], [g("g1", ["a"])], "g1", "a");
    expect(reconcile(prev, prev, false).groups).toBe(prev.groups);
  });

  it("drops a tab id listed in two groups from the second", () => {
    const prev = slice(["a", "b"], [g("g1", ["a", "b"]), g("g2", ["b"])], "g1", "a");
    const r = reconcile(prev, prev, false);
    expect(r.groups.map((x) => x.tabs)).toEqual([["a", "b"]]);
  });
});

describe("editor groups: moving and splitting", () => {
  it("moves a tab to another group and focuses it there", () => {
    const out = moveTab([g("g1", ["a", "b"], "a"), g("g2", ["c"])], "a", "g2");
    expect(out.map((x) => x.tabs)).toEqual([["b"], ["c", "a"]]);
    expect(out[1].active).toBe("a");
  });

  it("drops at an index, and re-orders within a group", () => {
    expect(moveTab([g("g1", ["a"]), g("g2", ["c", "d"])], "a", "g2", 1)[1].tabs).toEqual(["c", "a", "d"]);
    expect(moveTab([g("g1", ["a", "b", "c"])], "a", "g1", 3)[0].tabs).toEqual(["b", "c", "a"]);
    expect(moveTab([g("g1", ["a", "b", "c"])], "c", "g1", 0)[0].tabs).toEqual(["c", "a", "b"]);
    expect(moveTab([g("g1", ["a", "b", "c"])], "a", "g1", 2)[0].tabs).toEqual(["b", "a", "c"]);
  });

  it("puts a preview's successor in its place, focused only if the preview was", () => {
    const gs = [g("g1", ["a", "p", "b"], "p"), g("g2", ["c"])];
    const out = replaceTab(gs, "p", "q");
    expect(out[0]).toMatchObject({ tabs: ["a", "q", "b"], active: "q" });
    expect(out[1]).toBe(gs[1]);
    expect(replaceTab([g("g1", ["a", "p"], "a")], "p", "q")[0].active).toBe("a");
    // Through the store's own bookkeeping: same place, no detour by a neighbour.
    const next = { ...slice(["a", "q", "b", "c"], out, "g1", "q") };
    expect(reconcile(slice(["a", "p", "b", "c"], gs, "g1", "p"), next, true)).toMatchObject({ active: "q", activeGroup: "g1", groups: out });
  });

  it("splits a group in two, halving its width", () => {
    const { groups, id } = splitAfter([g("g1", ["a"], "a", 2), g("g9", ["z"])], "g1", "b");
    expect(groups.map((x) => x.id)).toEqual(["g1", id, "g9"]);
    expect(groups[0].size).toBe(1);
    expect(groups[1]).toMatchObject({ tabs: ["b"], active: "b", size: 1 });
  });

  it("resizes neighbours without letting either collapse", () => {
    const gs = [g("g1", ["a"]), g("g2", ["b"])];
    expect(resizePair(gs, 0, 0.5).map((x) => x.size)).toEqual([1.5, 0.5]);
    expect(resizePair(gs, 0, 5, 0.2).map((x) => x.size)).toEqual([1.8, 0.2].map((n) => expect.closeTo(n, 9)));
    expect(resizePair(gs, 1, 1)).toBe(gs);
  });
});

describe("editor groups: the store keeps flat tabs and groups in step", () => {
  it("routes openFile-style updates, closes and focus through the groups", () => {
    update({ tabs: [], groups: [g("g1", [])], activeGroup: "g1" });
    update((s) => ({ tabs: [...s.tabs, file("a")], active: "a" }));
    update((s) => ({ tabs: [...s.tabs, file("b")], active: "b" }));
    const { groups, id } = splitAfter(getState().groups, "g1", "c");
    update((s) => ({ tabs: [...s.tabs, file("c", "/ws/b.py")], groups, activeGroup: id }));
    expect(getState().active).toBe("c");
    expect(getState().groups.map((x) => x.tabs)).toEqual([["a", "b"], ["c"]]);
    update({ active: "a" }); // e.g. clicking a.py in the explorer
    expect(getState().activeGroup).toBe("g1");
    update((s) => ({ tabs: s.tabs.filter((t) => t.id !== "c") }));
    expect(getState().groups).toHaveLength(1);
    expect(getState().active).toBe("a");
  });
});

describe("minimalChange (reloading a file in place)", () => {
  it("replaces only the span that differs", () => {
    expect(minimalChange("hello world", "hello there world")).toEqual({ from: 6, to: 6, insert: "there " });
    expect(minimalChange("abc", "abc")).toBeNull();
    expect(minimalChange("aXc", "aYc")).toEqual({ from: 1, to: 2, insert: "Y" });
    expect(minimalChange("aaa", "aa")).toEqual({ from: 2, to: 3, insert: "" });
    expect(minimalChange("", "new")).toEqual({ from: 0, to: 0, insert: "new" });
  });

  it("applying the change gives the new text", () => {
    for (const [a, b] of [["line1\nline2\n", "line1\nchanged\nline2\n"], ["xyzxyz", "xyz"], ["abab", "ab"], ["", ""]]) {
      const c = minimalChange(a, b);
      expect(c ? a.slice(0, c.from) + c.insert + a.slice(c.to) : a).toBe(b);
    }
  });
});

describe("session serialisation", () => {
  const state = (): Pick<State, "tabs" | "groups" | "activeGroup" | "sidebar" | "sidebarVisible" | "panel" | "panelVisible" | "layout"> => ({
    tabs: [file("t1", "/ws/a.py"), file("t2", "/ws/b.py"), { id: "t3", kind: "view", view: "history", title: "History", props: { repo: "perihelion" } }, file("t4", "/ws/a.py")],
    groups: [g("g1", ["t1", "t2", "t3"], "t2", 1.4), g("g2", ["t4"], "t4", 0.6)],
    activeGroup: "g2",
    sidebar: "scm",
    sidebarVisible: false,
    panel: "terminal",
    panelVisible: true,
    layout: { sidebarWidth: 300, panelHeight: 200 },
  });
  const pos: Record<string, Position> = { t1: { anchor: 5, head: 9, top: 120 }, t4: { anchor: 0, head: 0, top: 0 } };

  it("saves tabs by what they show, in their groups, with positions", () => {
    const d = serializeSession(state(), "/ws", (id) => pos[id], [{ cwd: "/ws/src", title: "src" }], 0);
    expect(d.groups).toEqual([
      {
        tabs: [
          { kind: "file", path: "/ws/a.py", anchor: 5, head: 9, top: 120 },
          { kind: "file", path: "/ws/b.py" },
          { kind: "view", view: "history", title: "History", props: { repo: "perihelion" } },
        ],
        active: 1,
        size: 1.4,
      },
      { tabs: [{ kind: "file", path: "/ws/a.py", anchor: 0, head: 0, top: 0 }], active: 0, size: 0.6 },
    ]);
    expect(d.activeGroup).toBe(1);
    expect(d).toMatchObject({ sidebar: "scm", sidebarVisible: false, panelVisible: true, layout: { sidebarWidth: 300, panelHeight: 200 } });
    expect(JSON.stringify(d)).not.toMatch(/"t\d"/); // no per-load tab ids on disk
  });

  it("round-trips through JSON back into tabs and groups", () => {
    const d = serializeSession(state(), "/ws", (id) => pos[id], [{ cwd: "/ws", title: "ws" }], 0);
    const parsed = parseSession(JSON.stringify(d), "/ws")!;
    expect(parsed).toEqual(d);
    let n = 0;
    let m = 0;
    const { patch, positions } = sessionToState(parsed, () => `r${++n}`, () => `q${++m}`);
    expect(patch.tabs!.map((t) => (t.kind === "file" ? t.path : t.view))).toEqual(["/ws/a.py", "/ws/b.py", "history", "/ws/a.py"]);
    expect(patch.groups).toEqual([
      { id: "q1", tabs: ["r1", "r2", "r3"], active: "r2", size: 1.4 },
      { id: "q2", tabs: ["r4"], active: "r4", size: 0.6 },
    ]);
    expect(patch.activeGroup).toBe("q2");
    expect(positions.get("r1")).toEqual({ anchor: 5, head: 9, top: 120 });
    expect(patch).toMatchObject({ sidebar: "scm", sidebarVisible: false, panelVisible: true });
  });

  it("skips tabs the caller rejects (files deleted since) and empty groups", () => {
    const d = serializeSession(state(), "/ws", () => undefined);
    let n = 0;
    const { patch } = sessionToState(d, () => `r${++n}`, () => `q${n}`, (t) => !(t.kind === "file" && t.path === "/ws/a.py"));
    expect(patch.groups).toHaveLength(1);
    expect(patch.tabs!.map((t) => t.title)).toEqual(["b.py", "History"]);
    expect(patch.groups![0].active).toBe("r1");
  });

  it("rejects other folders' sessions and garbage, and repairs bad fields", () => {
    const d = serializeSession(state(), "/ws", () => undefined);
    expect(parseSession(JSON.stringify(d), "/other")).toBeNull();
    expect(parseSession("{nope", "/ws")).toBeNull();
    expect(parseSession(JSON.stringify({ ...d, version: 2 }), "/ws")).toBeNull();
    const messy = {
      version: 1,
      folder: "/ws",
      groups: [{ tabs: [{ kind: "file", path: "relative.py" }, { kind: "file", path: "/ws/ok.py", anchor: -3, top: "x" }, 42], active: 9, size: "big" }, { tabs: [] }],
      activeGroup: 7,
      layout: { sidebarWidth: 99999 },
      terminals: [{ cwd: "/ws" }, { cwd: 5 }, { cwd: "/ws/a", beside: true }, { cwd: "/ws/b", beside: "x" }],
    };
    const p = parseSession(JSON.stringify(messy), "/ws")!;
    expect(p.groups).toEqual([{ tabs: [{ kind: "file", path: "/ws/ok.py" }], active: 0, size: 1 }]);
    expect(p.activeGroup).toBe(0);
    expect(p.layout).toEqual({ sidebarWidth: 700, panelHeight: 260 });
    expect(p.terminals).toEqual([{ cwd: "/ws", title: "ws" }, { cwd: "/ws/a", title: "a", beside: true }, { cwd: "/ws/b", title: "b" }]);
    expect(p).toMatchObject({ sidebar: "explorer", sidebarVisible: true, panelVisible: false });
  });
});
