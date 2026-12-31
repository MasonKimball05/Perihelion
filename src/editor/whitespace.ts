// Spaces as dots and tabs as lines, everywhere or only in what's selected.

import { RangeSetBuilder, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";

const spaces = Decoration.mark({ class: "cm-space" });
const tab = Decoration.mark({ class: "cm-tab-mark" });

const theme = EditorView.baseTheme({
  // One dot a column, drawn behind the spaces, so a run of them is one element.
  ".cm-space": { background: "radial-gradient(circle at center, color-mix(in srgb, var(--muted) 65%, transparent) 0.08em, transparent 0.1em) left center / 1ch 100% repeat-x" },
  ".cm-tab-mark": { background: "linear-gradient(color-mix(in srgb, var(--muted) 45%, transparent), color-mix(in srgb, var(--muted) 45%, transparent)) center / calc(100% - 0.4ch) 1px no-repeat" },
});

const plugin = (selectedOnly: boolean) =>
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || (selectedOnly && u.selectionSet)) this.decorations = this.build(u.view);
      }
      build(view: EditorView) {
        const marks = new RangeSetBuilder<Decoration>();
        const picked = view.state.selection.ranges.filter((r) => !r.empty);
        for (const seen of view.visibleRanges) {
          const parts = selectedOnly ? picked.map((r) => ({ from: Math.max(r.from, seen.from), to: Math.min(r.to, seen.to) })) : [seen];
          for (const { from, to } of parts) {
            if (from >= to) continue;
            for (const m of view.state.sliceDoc(from, to).matchAll(/ +|\t/g)) marks.add(from + m.index, from + m.index + m[0].length, m[0] === "\t" ? tab : spaces);
          }
        }
        return marks.finish();
      }
    },
    { decorations: (v) => v.decorations },
  );

const everywhere = [plugin(false), theme];
const inSelection = [plugin(true), theme];
export const whitespace = (show: "off" | "selection" | "all"): Extension => (show === "all" ? everywhere : show === "selection" ? inSelection : []);
