// The lightbulb: when the cursor's line has a problem, a quiet `Quick fix ${keyText("editor.quickFix")}`
// appears at its end; clicking it (or ⌘.) lists the fixes. It only reads
// diagnostics Perihelion already has, so it costs nothing until it's clicked.

import { StateEffect, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { getState, subscribe } from "../store";
import { quickFix } from "./codeActions";
import { keyText } from "../commands";

const refresh = StateEffect.define<null>();

class Bulb extends WidgetType {
  constructor(readonly path: string) {
    super();
  }
  eq() {
    return true;
  }
  toDOM(view: EditorView) {
    const b = document.createElement("button");
    b.className = "cm-lightbulb";
    b.textContent = `Quick fix ${keyText("editor.quickFix")}`;
    b.title = "Show fixes for the problem on this line";
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => quickFix(view, this.path);
    return b;
  }
  ignoreEvent() {
    return true;
  }
}

export function lightbulb(path: string): Extension {
  const build = (view: EditorView): DecorationSet => {
    if (!view.hasFocus && !view.state.selection.main.empty) return Decoration.none;
    const diags = getState().diagnostics[path];
    if (!diags?.length) return Decoration.none;
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    if (!diags.some((d) => d.line === line.number && (d.severity === "error" || d.severity === "warning"))) return Decoration.none;
    return Decoration.set([Decoration.widget({ widget: new Bulb(path), side: 1 }).range(line.to)]);
  };
  return [
    ViewPlugin.fromClass(
      class {
        decorations: DecorationSet;
        private unsub: () => void;
        constructor(view: EditorView) {
          this.decorations = build(view);
          // New diagnostics arrive from the server, not from an editor change.
          let last = getState().diagnostics[path];
          this.unsub = subscribe(() => {
            const now = getState().diagnostics[path];
            if (now !== last) {
              last = now;
              queueMicrotask(() => view.dispatch({ effects: refresh.of(null) }));
            }
          });
        }
        update(u: ViewUpdate) {
          if (u.selectionSet || u.docChanged || u.focusChanged || u.transactions.some((t) => t.effects.some((e) => e.is(refresh)))) {
            this.decorations = build(u.view);
          }
        }
        destroy() {
          this.unsub();
        }
      },
      { decorations: (v) => v.decorations },
    ),
    EditorView.baseTheme({
      ".cm-lightbulb": {
        marginLeft: "2em",
        padding: "0 7px",
        border: "none",
        borderRadius: "4px",
        font: "inherit",
        fontFamily: "var(--ui-font)",
        fontSize: "0.85em",
        cursor: "pointer",
        color: "var(--warning)",
        background: "color-mix(in srgb, var(--warning) 12%, transparent)",
      },
      ".cm-lightbulb:hover": { background: "var(--warning)", color: "var(--onAccent)" },
    }),
  ];
}
