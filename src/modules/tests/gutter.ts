// Beside each test in the editor: a button that runs it, which then shows
// how it went.

import { RangeSet, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, gutter, GutterMarker, ViewPlugin } from "@codemirror/view";
import { update } from "../../store";
import { resultsFor, worst, type Status } from "./parse";
import { suiteFor, testsIn, type Suite } from "./runners";
import { debugNamed, getTests, onTestsChange, runNamed } from "./state";

const LOOK: Record<Status | "none", { d: string; title: string }> = {
  none: { d: "M8 5.5v13l10-6.5z", title: "Run this test" },
  passed: { d: "M5 12.5l4.5 4.5L19 7", title: "Passed. Click to run it again." },
  failed: { d: "M6 6l12 12M18 6L6 18", title: "Failed. Click to run it again." },
  skipped: { d: "M5 12h14", title: "Skipped. Click to run it." },
  running: { d: "M5 12h.01M12 12h.01M19 12h.01", title: "Running" },
};

class TestMarker extends GutterMarker {
  constructor(
    readonly status: Status | "none",
    readonly name: string,
    readonly message: string,
  ) {
    super();
  }
  eq(o: TestMarker) {
    return o.status === this.status && o.name === this.name && o.message === this.message;
  }
  toDOM() {
    const b = document.createElement("span");
    b.className = `test-mark ${this.status}`;
    b.title = this.message ? `${this.message}\n\n${LOOK[this.status].title}` : LOOK[this.status].title;
    b.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="${LOOK[this.status].d}"/></svg>`;
    return b;
  }
}

const setMarks = StateEffect.define<RangeSet<TestMarker>>();
const marks = StateField.define<RangeSet<TestMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setMarks)) return e.value;
    return tr.docChanged ? value.map(tr.changes) : value;
  },
});

/** The suite an open file belongs to, and its path in there. */
function placeOf(path: string): { suite: Suite; file: string } | null {
  const { root, suites } = getTests();
  const top = root?.replace(/\/+$/, "");
  if (!top || !path.startsWith(top + "/")) return null;
  const rel = path.slice(top.length + 1);
  const suite = suiteFor(suites.map((s) => s.suite), rel);
  return suite && { suite, file: suite.dir ? rel.slice(suite.dir.length + 1) : rel };
}

function run(path: string, name: string, debug = false) {
  const place = placeOf(path);
  if (!place) return;
  if (debug) return debugNamed(place.suite, place.file, name);
  update({ panel: "tests", panelVisible: true });
  runNamed(place.suite, place.file, name);
}

/** Runs (or debugs) the test the cursor is in: the last one that starts at or above it. */
export function runTestAt(view: EditorView, path: string, debug = false): boolean {
  const place = placeOf(path);
  const line = view.state.doc.lineAt(view.state.selection.main.head).number;
  const all = place ? testsIn(view.state.doc.toString(), place.suite.kind).filter((d) => d.line <= line) : [];
  if (!all.length) return false;
  run(path, all[all.length - 1].name, debug);
  return true;
}

export function testGutter(path: string): Extension {
  const plugin = ViewPlugin.define((view) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      timer = undefined;
      const place = placeOf(path);
      const results = place && getTests().suites.find((s) => s.suite.id === place.suite.id)?.results;
      const found = place ? testsIn(view.state.doc.toString(), place.suite.kind) : [];
      if (!found.length && !view.state.field(marks).size) return;
      const list = found.map((d) => {
        const r = worst(resultsFor(place!.suite.kind, results?.values() ?? [], place!.file, d.name));
        const message = r?.status === "failed" ? (r.message ?? "").split("\n").slice(0, 12).join("\n") : "";
        return new TestMarker(r?.status ?? "none", d.name, message).range(view.state.doc.line(d.line).from);
      });
      view.dispatch({ effects: setMarks.of(RangeSet.of(list, true)) });
    };
    const soon = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(draw, ms);
    };
    soon(0);
    // While a suite runs its results change every frame: a few times a second will do.
    const stop = onTestsChange(() => {
      if (timer === undefined) soon(200);
    });
    return {
      update(u) {
        if (u.docChanged) soon(300);
      },
      destroy() {
        clearTimeout(timer);
        stop();
      },
    };
  });
  return [
    marks,
    plugin,
    gutter({
      class: "cm-test-gutter",
      markers: (v) => v.state.field(marks),
      domEventHandlers: {
        mousedown(view, line, event) {
          let name: string | null = null;
          view.state.field(marks).between(line.from, line.from, (_from, _to, m) => {
            name = m.name;
            return false;
          });
          if (name === null || (event as MouseEvent).button !== 0) return false;
          run(path, name);
          return true;
        },
      },
    }),
  ];
}
