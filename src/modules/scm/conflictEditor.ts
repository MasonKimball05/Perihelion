// The editor side of conflict resolution. git's raw markers
//
//   <<<<<<< HEAD          =======          >>>>>>> feature
//
// are replaced by labelled headers that say what each half actually is
// ("Your branch: main", "Incoming from feature/discounts"), who last changed
// it and when, with "Keep main / Keep feature/discounts / Keep both" buttons.
// "Show raw markers" switches back to what git wrote. The text in the file is
// unchanged either way; only how it's drawn differs.

import { RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { timeAgo } from "../repos/flags";
import { describeSides, parseConflicts, resolution, type Choice, type Conflict, type ConflictSides } from "./conflicts";
import { getScm, onScmChange } from "./state";

// ---- what each side is, per file (asked from git once, cached until status changes) ----

const sidesCache = new Map<string, Promise<ConflictSides | null>>();
onScmChange(() => sidesCache.clear());

function sidesFor(path: string): Promise<ConflictSides | null> {
  const top = getScm()?.top;
  if (!top || !path.startsWith(top + "/")) return Promise.resolve(null);
  let p = sidesCache.get(path);
  if (!p) {
    p = invoke<ConflictSides>("git_conflict_sides", { top, path: path.slice(top.length + 1) }).catch(() => null);
    sidesCache.set(path, p);
  }
  return p;
}

// ---- raw-marker toggle ----

const toggleRaw = StateEffect.define<boolean>();
const rawField = StateField.define<boolean>({
  create: () => false,
  update: (v, tr) => tr.effects.reduce((acc, e) => (e.is(toggleRaw) ? e.value : acc), v),
});

// ---- widgets ----

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function choose(view: EditorView, from: number, choice: Choice) {
  // Re-find the block by position: the document may have changed since drawing.
  const now = parseConflicts(view.state.doc.toString()).find((x) => x.from === from);
  if (!now) return;
  view.dispatch({ changes: { from: now.from, to: now.to, insert: resolution(now, choice) }, userEvent: "input.resolve" });
  view.focus();
}

function button(label: string, title: string, onClick: () => void, cls = "") {
  const b = el("button", cls, label);
  b.title = title;
  b.onmousedown = (e) => e.preventDefault(); // keep the editor's selection
  b.onclick = onClick;
  return b;
}

/** Fills a side header (title, last commit) once git has answered. */
function fillSide(head: HTMLElement, c: Conflict, which: "current" | "incoming", path: string) {
  const title = head.querySelector(".cfl-title")!;
  const meta = head.querySelector(".cfl-meta")!;
  sidesFor(path).then((sides) => {
    const text = describeSides(sides, { current: c.currentLabel, incoming: c.incomingLabel })[which];
    title.textContent = text.title;
    head.title = text.explain;
    const commit = sides?.[which].commit;
    meta.textContent = commit ? `“${commit.subject}” by ${commit.author}, ${timeAgo(commit.date)} (${commit.sha})` : "";
    // Button labels too, once we know the branch names.
    const bar = head.closest(".cfl")?.querySelector(".cfl-actions");
    if (which === "current" && bar) {
      const d = describeSides(sides, { current: c.currentLabel, incoming: c.incomingLabel });
      const [keepCur, keepInc] = bar.querySelectorAll("button");
      if (keepCur) keepCur.textContent = d.current.keep;
      if (keepInc) keepInc.textContent = d.incoming.keep;
    }
  });
}

function sideHeader(cls: string, c: Conflict, which: "current" | "incoming", path: string) {
  const head = el("div", `cfl-side ${cls}`);
  const fallback = describeSides(null, { current: c.currentLabel, incoming: c.incomingLabel })[which];
  head.append(el("span", "cfl-swatch"), el("span", "cfl-title", fallback.title), el("span", "cfl-meta"));
  fillSide(head, c, which, path);
  return head;
}

/** Replaces the <<<<<<< line: the action bar plus the first side's header. */
class Top extends WidgetType {
  constructor(
    readonly c: Conflict,
    readonly index: number,
    readonly total: number,
    readonly path: string,
  ) {
    super();
  }
  eq(o: Top) {
    return o.c.from === this.c.from && o.c.current === this.c.current && o.c.incoming === this.c.incoming && o.total === this.total;
  }
  toDOM(view: EditorView) {
    const wrap = el("div", "cfl cfl-top");
    const bar = el("div", "cfl-actions");
    const d = describeSides(null, { current: this.c.currentLabel, incoming: this.c.incomingLabel });
    bar.append(
      el("span", "cfl-count", this.total > 1 ? `Conflict ${this.index + 1} of ${this.total}` : "Conflict"),
      button(d.current.keep, "Use the first version below and drop the second", () => choose(view, this.c.from, "current")),
      button(d.incoming.keep, "Use the second version below and drop the first", () => choose(view, this.c.from, "incoming")),
      button("Keep both", "Keep both versions, first then second", () => choose(view, this.c.from, "both")),
    );
    if (this.c.base !== null) bar.append(button("Keep original", "Go back to how it was before either change", () => choose(view, this.c.from, "base")));
    bar.append(button("Show raw markers", "Show the <<<<<<< ======= >>>>>>> lines git wrote", () => view.dispatch({ effects: toggleRaw.of(true) }), "cfl-link"));
    wrap.append(bar, sideHeader("cfl-current", this.c, "current", this.path));
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

/** Replaces the ======= line: the second side's header. */
class Middle extends WidgetType {
  constructor(
    readonly c: Conflict,
    readonly path: string,
  ) {
    super();
  }
  eq(o: Middle) {
    return o.c.from === this.c.from && o.c.incoming === this.c.incoming;
  }
  toDOM() {
    const wrap = el("div", "cfl");
    wrap.append(sideHeader("cfl-incoming", this.c, "incoming", this.path));
    return wrap;
  }
}

/** Replaces the ||||||| line (diff3 style): the original, before either change. */
class Base extends WidgetType {
  toDOM() {
    const wrap = el("div", "cfl");
    const head = el("div", "cfl-side cfl-base");
    head.title = "How these lines looked before either side changed them (the common ancestor).";
    head.append(el("span", "cfl-swatch"), el("span", "cfl-title", "Original, before either change"));
    wrap.append(head);
    return wrap;
  }
  eq() {
    return true;
  }
}

/** Replaces the >>>>>>> line: a closing edge. */
class End extends WidgetType {
  toDOM() {
    return el("div", "cfl-end");
  }
  eq() {
    return true;
  }
}

/** Raw mode: git's markers stay visible; just a compact bar above them. */
class RawBar extends WidgetType {
  constructor(readonly c: Conflict) {
    super();
  }
  eq(o: RawBar) {
    return o.c.from === this.c.from;
  }
  toDOM(view: EditorView) {
    const bar = el("div", "cfl-actions cfl-raw");
    bar.append(
      el("span", "cfl-count", "<<<<<<< first version, ======= second version, >>>>>>> end"),
      button("Use labels", "Hide the markers and label each side", () => view.dispatch({ effects: toggleRaw.of(false) }), "cfl-link"),
    );
    return bar;
  }
}

const line = (cls: string) => Decoration.line({ class: cls });

function build(state: EditorState, path: string): DecorationSet {
  const text = state.doc.toString();
  if (!text.includes("<<<<<<<")) return Decoration.none;
  const conflicts = parseConflicts(text);
  const raw = state.field(rawField);
  const b = new RangeSetBuilder<Decoration>();
  const doc = state.doc;
  conflicts.forEach((c, i) => {
    const startLine = doc.lineAt(c.markers.start).number;
    const endLine = doc.lineAt(c.markers.end).number;
    const baseLine = c.markers.base !== null ? doc.lineAt(c.markers.base).number : null;
    const sepLine = doc.lineAt(c.markers.sep).number;
    if (raw) b.add(c.from, c.from, Decoration.widget({ widget: new RawBar(c), side: -1, block: true }));
    for (let n = startLine; n <= endLine; n++) {
      const l = doc.line(n);
      const marker = n === startLine || n === sepLine || n === endLine || n === baseLine;
      if (marker && !raw) {
        const widget =
          n === startLine ? new Top(c, i, conflicts.length, path) : n === sepLine ? new Middle(c, path) : n === baseLine ? new Base() : new End();
        b.add(l.from, l.to, Decoration.replace({ widget, block: true }));
        continue;
      }
      let cls: string;
      if (marker) cls = "cm-conflict-marker";
      else if (n < (baseLine ?? sepLine)) cls = "cm-conflict-current";
      else if (baseLine !== null && n < sepLine) cls = "cm-conflict-base";
      else cls = "cm-conflict-incoming";
      b.add(l.from, l.from, line(cls));
    }
  });
  return b.finish();
}

/**
 * Conflict resolution for one file. Block widgets change the editor's height
 * layout, so CodeMirror requires them to come from a state field, not a view plugin.
 */
export function conflictResolver(path: string): Extension {
  const field = StateField.define<DecorationSet>({
    create: (state) => build(state, path),
    update: (deco, tr) => (tr.docChanged || tr.effects.some((e) => e.is(toggleRaw)) ? build(tr.state, path) : deco),
    provide: (f) => EditorView.decorations.from(f),
  });
  return [rawField, field, theme];
}

const theme = EditorView.baseTheme({
  ".cfl": { fontFamily: "var(--ui-font)", fontSize: "12px" },
  ".cfl-top": { marginTop: "6px" },
  ".cfl-actions": { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "4px", padding: "5px 8px", borderRadius: "8px 8px 0 0", background: "color-mix(in srgb, var(--text) 6%, transparent)" },
  ".cfl-actions.cfl-raw": { borderRadius: "6px", margin: "4px 0", fontFamily: "var(--ui-font)", fontSize: "12px" },
  ".cfl-count": { color: "var(--muted)", marginRight: "6px", fontWeight: "600" },
  ".cfl-actions button": { padding: "2px 9px", borderRadius: "5px", border: "none", cursor: "pointer", color: "var(--text)", background: "color-mix(in srgb, var(--text) 9%, transparent)", font: "inherit", fontWeight: "550" },
  ".cfl-actions button:hover": { background: "var(--accent)", color: "var(--onAccent)" },
  ".cfl-actions button.cfl-link": { marginLeft: "auto", background: "none", color: "var(--muted)", fontWeight: "400" },
  ".cfl-actions button.cfl-link:hover": { background: "none", color: "var(--text)", textDecoration: "underline" },
  ".cfl-side": { display: "flex", alignItems: "baseline", gap: "8px", padding: "4px 10px", cursor: "default" },
  ".cfl-swatch": { width: "8px", height: "8px", borderRadius: "2px", flexShrink: "0", alignSelf: "center" },
  ".cfl-title": { fontWeight: "650" },
  ".cfl-meta": { color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  ".cfl-current": { background: "color-mix(in srgb, var(--added) 20%, transparent)" },
  ".cfl-current .cfl-swatch": { background: "var(--added)" },
  ".cfl-incoming": { background: "color-mix(in srgb, var(--info) 22%, transparent)" },
  ".cfl-incoming .cfl-swatch": { background: "var(--info)" },
  ".cfl-base": { background: "color-mix(in srgb, var(--muted) 18%, transparent)" },
  ".cfl-base .cfl-swatch": { background: "var(--muted)" },
  ".cfl-end": { height: "6px", borderTop: "1px solid color-mix(in srgb, var(--info) 40%, transparent)", marginBottom: "6px" },
  ".cm-conflict-marker": { color: "var(--muted)", background: "color-mix(in srgb, var(--text) 6%, transparent)" },
  ".cm-conflict-current": { background: "color-mix(in srgb, var(--added) 10%, transparent)", boxShadow: "inset 3px 0 0 var(--added)" },
  ".cm-conflict-incoming": { background: "color-mix(in srgb, var(--info) 11%, transparent)", boxShadow: "inset 3px 0 0 var(--info)" },
  ".cm-conflict-base": { background: "color-mix(in srgb, var(--muted) 10%, transparent)", boxShadow: "inset 3px 0 0 var(--muted)" },
});
