// The symbol under the cursor lights up everywhere else it's used in the
// file. The language server knows which ones are really the same symbol;
// without one, it's the same name outside strings and comments.

import { StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";
import { sameName } from "../editor/localHover";
import { getState } from "../store";
import type { LspRange } from "./edits";
import { lspManager } from "./manager";
import { fromLsp, toLsp } from "./positions";

const read = Decoration.mark({ class: "cm-occurrence" });
const write = Decoration.mark({ class: "cm-occurrence cm-occurrence-write" });

const setMarks = StateEffect.define<DecorationSet>();
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setMarks)) return e.value;
    return tr.docChanged ? Decoration.none : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Whether the cursor is in one of the places already lit up. */
function onMark(state: EditorState): boolean {
  const { head } = state.selection.main;
  let on = false;
  state.field(marks).between(head, head, () => {
    on = true;
    return false;
  });
  return on;
}

export function occurrences(path: string): Extension {
  const plugin = ViewPlugin.define((view) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    let gone = false;
    const show = (set: DecorationSet) => {
      if (set.size || view.state.field(marks).size) view.dispatch({ effects: setMarks.of(set) });
    };
    const find = async () => {
      const id = ++asked;
      const { doc, selection } = view.state;
      const pos = selection.main.head;
      const word = view.state.wordAt(pos);
      if (!getState().settings.symbolHighlight || !selection.main.empty || selection.ranges.length > 1 || !word) return show(Decoration.none);
      let found: { from: number; to: number; write: boolean }[];
      if (await lspManager.canAnswer(path, "documentHighlightProvider").catch(() => false)) {
        const answer = await lspManager
          .requestFirst<{ range: LspRange; kind?: number }[]>(path, "textDocument/documentHighlight", "documentHighlightProvider", { position: toLsp(doc, pos) })
          .catch(() => null);
        found = (answer ?? []).map((h) => ({ from: fromLsp(doc, h.range.start), to: fromLsp(doc, h.range.end), write: h.kind === 3 }));
      } else {
        found = sameName(view.state, pos).map((r) => ({ ...r, write: false }));
      }
      // Moved on or typed since: another look is on its way.
      if (gone || id !== asked || view.state.doc !== doc || view.state.selection.main.head !== pos) return;
      // A single place is just the one the cursor is on.
      const ranges = found.length > 1 ? found.filter((r) => r.to > r.from).map((r) => (r.write ? write : read).range(r.from, r.to)) : [];
      show(Decoration.set(ranges, true));
    };
    return {
      update(u) {
        if (!u.docChanged && !u.selectionSet) return;
        // Between two of its uses, or along the name: nothing to ask again.
        if (!u.docChanged && u.state.selection.main.empty && onMark(u.state)) return;
        asked++;
        clearTimeout(timer);
        timer = setTimeout(() => void find(), u.docChanged ? 400 : 150);
      },
      destroy() {
        gone = true;
        clearTimeout(timer);
      },
    };
  });
  return [marks, plugin, theme];
}

const theme = EditorView.baseTheme({
  ".cm-occurrence": { backgroundColor: "color-mix(in srgb, var(--text) 13%, transparent)", borderRadius: "2px" },
  ".cm-occurrence-write": { backgroundColor: "color-mix(in srgb, var(--accent) 24%, transparent)" },
});
