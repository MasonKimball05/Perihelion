// The editor side of debugging: a breakpoint gutter (click to toggle,
// right-click for a condition or logpoint), the current execution line while
// paused, and the values of that line's variables at its end.
//
// Breakpoints are stored as positions in the document, so typing above one
// moves it with its line; the new line numbers flow back to breakpoints.ts.

import { RangeSet, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutter, hoverTooltip, ViewPlugin, WidgetType } from "@codemirror/view";
import { fromBackup, viewsForPath } from "../editor/registry";
import { openDialog } from "../ui/Dialog";
import { breakpointsFor, moveBreakpoints, onBreakpointsChange, toggleBreakpoint, updateBreakpoint, type Breakpoint } from "./breakpoints";
import { evaluate, getDebug, onDebugChange, variables } from "./session";
import { hoverExpression } from "./hoverExpr";

class BpMarker extends GutterMarker {
  constructor(readonly bp: Breakpoint) {
    super();
  }
  eq(o: BpMarker) {
    return o.bp.enabled === this.bp.enabled && o.bp.verified === this.bp.verified && !!o.bp.condition === !!this.bp.condition && !!o.bp.logMessage === !!this.bp.logMessage;
  }
  toDOM() {
    const el = document.createElement("div");
    const kind = this.bp.logMessage ? "log" : this.bp.condition ? "cond" : "plain";
    el.className = `cm-bp cm-bp-${kind}${this.bp.enabled ? "" : " off"}${this.bp.verified === false ? " unverified" : ""}`;
    el.title = this.bp.logMessage
      ? `Logpoint: ${this.bp.logMessage}`
      : this.bp.condition
        ? `Breakpoint when ${this.bp.condition}`
        : this.bp.verified === false
          ? `Breakpoint couldn't be placed${this.bp.message ? `: ${this.bp.message}` : ""}`
          : "Breakpoint (click to remove, right-click to edit)";
    return el;
  }
}

class CurrentMarker extends GutterMarker {
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-debug-arrow";
    return el;
  }
}

const setBps = StateEffect.define<Breakpoint[]>();
const setCurrent = StateEffect.define<{ line: number; inline: string } | null>();

function build(state: EditorState, list: Breakpoint[]) {
  const doc = state.doc;
  return RangeSet.of(
    list.filter((b) => b.line <= doc.lines).map((b) => new BpMarker(b).range(doc.line(b.line).from)),
    true,
  );
}

function bpField(path: string) {
  return StateField.define<RangeSet<BpMarker>>({
    create: (s) => build(s, breakpointsFor(path)),
    update(set, tr) {
      for (const e of tr.effects) if (e.is(setBps)) return build(tr.state, e.value);
      if (tr.annotation(fromBackup)) return build(tr.state, breakpointsFor(path));
      return tr.docChanged ? set.map(tr.changes) : set;
    },
  });
}

class InlineValues extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(o: InlineValues) {
    return o.text === this.text;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-debug-inline";
    el.textContent = this.text;
    return el;
  }
}

const currentField = StateField.define<{ line: number; inline: string } | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setCurrent)) return e.value;
    return v && tr.docChanged ? null : v;
  },
});

const currentDecorations = EditorView.decorations.compute([currentField], (state) => {
  const cur = state.field(currentField);
  if (!cur || cur.line > state.doc.lines) return Decoration.none;
  const l = state.doc.line(cur.line);
  const decos = [Decoration.line({ class: "cm-debug-current" }).range(l.from)];
  if (cur.inline) decos.push(Decoration.widget({ widget: new InlineValues(cur.inline), side: 1 }).range(l.to));
  return Decoration.set(decos);
});

async function editBreakpoint(path: string, line: number) {
  const b = breakpointsFor(path).find((x) => x.line === line);
  const r = await openDialog({
    title: `Breakpoint on line ${line}`,
    message: "Leave both empty for a plain breakpoint. A log message turns it into a logpoint: it prints instead of stopping; {expressions} in braces are evaluated.",
    submit: b ? "Save" : "Add",
    fields: [
      { id: "condition", label: "Only stop when", type: "text", value: b?.condition ?? "", placeholder: "count > 3" },
      { id: "log", label: "Log message", type: "text", value: b?.logMessage ?? "", placeholder: "total is {total}" },
      { id: "enabled", label: "Enabled", type: "checkbox", value: b?.enabled ?? true },
    ],
  });
  if (!r) return;
  if (!b) toggleBreakpoint(path, line);
  updateBreakpoint(path, line, { condition: String(r.condition).trim() || undefined, logMessage: String(r.log).trim() || undefined, enabled: !!r.enabled });
}

/** Breakpoints and the execution line for one file's editor. */
export function debugExtension(path: string): Extension {
  const field = bpField(path);
  const lineOf = (view: EditorView, pos: number) => view.state.doc.lineAt(pos).number;
  return [
    field,
    currentField,
    currentDecorations,
    ViewPlugin.define((view) => {
      const untrack = trackView(view, path);
      return { destroy: untrack };
    }),
    gutter({
      class: "cm-bp-gutter",
      markers: (view) => {
        const cur = view.state.field(currentField);
        const bps = view.state.field(field);
        if (!cur || cur.line > view.state.doc.lines) return bps;
        return RangeSet.of<GutterMarker>([...rangesOf(bps), new CurrentMarker().range(view.state.doc.line(cur.line).from)], true);
      },
      initialSpacer: () => new BpMarker({ line: 1, enabled: true }),
      domEventHandlers: {
        mousedown(view, block, event) {
          if ((event as MouseEvent).button !== 0) return false;
          toggleBreakpoint(path, lineOf(view, block.from));
          return true;
        },
        contextmenu(view, block, event) {
          event.preventDefault();
          editBreakpoint(path, lineOf(view, block.from));
          return true;
        },
      },
    }),
    debugHover,
    // Lines moved under the breakpoints: tell the store where they are now.
    EditorView.updateListener.of((u) => {
      if (!u.docChanged) return;
      const lines: number[] = [];
      u.state.field(field).between(0, u.state.doc.length, (from) => void lines.push(u.state.doc.lineAt(from).number));
      moveBreakpoints(path, lines);
    }),
  ];

  function rangesOf(set: RangeSet<BpMarker>) {
    const out: ReturnType<GutterMarker["range"]>[] = [];
    set.between(0, 1e9, (from, _to, m) => void out.push(m.range(from)));
    return out;
  }
}

/** While paused: hover a name to see its value in the selected stack frame. */
const debugHover = hoverTooltip(
  async (view, pos) => {
    if (getDebug().status !== "paused") return null;
    const line = view.state.doc.lineAt(pos);
    const hit = hoverExpression(line.text, pos - line.from);
    if (!hit) return null;
    const r = await evaluate(hit.expr, "hover").catch(() => null);
    if (!r || getDebug().status !== "paused") return null;
    return {
      pos: line.from + hit.from,
      end: line.from + hit.to,
      above: true,
      create: () => {
        const dom = document.createElement("div");
        dom.className = "cm-debug-hover";
        const name = document.createElement("span");
        name.className = "cm-debug-hover-name";
        name.textContent = hit.expr;
        const value = document.createElement("pre");
        value.textContent = r.result.length > 2000 ? r.result.slice(0, 2000) + "…" : r.result;
        dom.append(name, value);
        if (r.variablesReference) {
          const more = document.createElement("div");
          more.className = "cm-debug-hover-more";
          dom.append(more);
          variables(r.variablesReference).then((vars) => {
            more.textContent = vars
              .filter((v) => !v.name.startsWith("__") && v.name !== "special variables" && v.name !== "function variables")
              .slice(0, 12)
              .map((v) => `${v.name}: ${v.value.length > 60 ? v.value.slice(0, 59) + "…" : v.value}`)
              .join("\n");
          });
        }
        return { dom };
      },
    };
  },
  { hoverTime: 350 },
);

/** Toggles a breakpoint on the cursor's line of the given view (F9). */
export function toggleAtCursor(view: EditorView, path: string) {
  toggleBreakpoint(path, view.state.doc.lineAt(view.state.selection.main.head).number);
}

// ---------------- keeping every open editor in step ----------------

onBreakpointsChange((path) => {
  const paths = path ? [path] : null;
  for (const v of allViews()) {
    const p = pathOf(v);
    if (p && (!paths || paths.includes(p))) v.dispatch({ effects: setBps.of(breakpointsFor(p)) });
  }
});

// The execution line follows the selected stack frame.
let lastKey = "";
onDebugChange(async () => {
  const d = getDebug();
  const frame = d.status === "paused" ? d.frames.find((f) => f.id === d.frameId) : null;
  const key = frame ? `${frame.path}:${frame.line}:${d.scopes.length}` : "";
  if (key === lastKey) return;
  lastKey = key;
  for (const v of allViews()) v.dispatch({ effects: setCurrent.of(null) });
  if (!frame?.path) return;
  const views = viewsForPath(frame.path);
  views.forEach((v) => v.dispatch({ effects: setCurrent.of({ line: frame.line, inline: "" }) }));
  // Inline values: the locals that appear on the paused line.
  const locals = d.scopes.find((s) => !s.expensive);
  if (!locals || !views.length) return;
  const vars = await variables(locals.variablesReference);
  if (lastKey !== key) return;
  const text = views[0].state.doc.line(Math.min(frame.line, views[0].state.doc.lines)).text;
  const shown = vars.filter((x) => new RegExp(`\\b${x.name.replace(/[^\w]/g, "")}\\b`).test(text) && x.name.trim()).slice(0, 4);
  const inline = shown.map((x) => `${x.name} = ${x.value.length > 40 ? x.value.slice(0, 39) + "…" : x.value}`).join("   ");
  views.forEach((v) => v.dispatch({ effects: setCurrent.of({ line: frame.line, inline }) }));
});

// Views register themselves so the listeners above can reach them.
const live = new Map<EditorView, string>();
function allViews() {
  return [...live.keys()].filter((v) => v.dom.isConnected || live.delete(v) || false);
}
const pathOf = (v: EditorView) => live.get(v);
function trackView(view: EditorView, path: string) {
  live.set(view, path);
  return () => void live.delete(view);
}
