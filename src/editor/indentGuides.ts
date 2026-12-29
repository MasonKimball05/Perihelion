// Faint vertical lines at each level of indentation. One decoration per line
// on screen, drawn by CSS, so they follow the text when it scrolls or wraps.

import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { getIndentUnit } from "@codemirror/language";
import { guideColumns, indentStep } from "./indent";

const made = new Map<string, Decoration>();
function guides(columns: number, step: number): Decoration {
  const key = `${columns}/${step}`;
  let d = made.get(key);
  if (!d) made.set(key, (d = Decoration.line({ class: "cm-guides", attributes: { style: `--guides:${columns}ch;--guide-step:${step}ch` } })));
  return d;
}

const plugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.startState.tabSize !== u.state.tabSize) this.decorations = this.build(u.view);
    }
    build(view: EditorView) {
      const { doc, tabSize } = view.state;
      const lineAt = (n: number) => doc.line(n).text;
      const step = indentStep(lineAt, doc.lines, tabSize, getIndentUnit(view.state));
      const out = [];
      for (const { from, to } of view.visibleRanges) {
        for (let pos = from; pos <= to; ) {
          const line = doc.lineAt(pos);
          const columns = guideColumns(lineAt, doc.lines, line.number, tabSize);
          if (columns > 0) out.push(guides(columns, step).range(line.from));
          pos = line.to + 1;
        }
      }
      return Decoration.set(out);
    }
  },
  { decorations: (v) => v.decorations },
);

export const indentGuides = [
  plugin,
  EditorView.baseTheme({
    ".cm-guides": { position: "relative" },
    ".cm-guides::before": {
      content: '""',
      position: "absolute",
      left: "6px", // where .cm-line's text starts (setup.ts)
      top: 0,
      bottom: 0,
      width: "var(--guides)",
      pointerEvents: "none",
      background: "repeating-linear-gradient(to right, color-mix(in srgb, var(--text) 13%, transparent) 0 1px, transparent 1px var(--guide-step))",
    },
  }),
];
