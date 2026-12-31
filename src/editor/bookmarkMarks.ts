// A file's bookmarks in its editor: the marked lines' numbers, and a bar at
// their start. No gutter of their own, so nothing moves when you add the first.

import { RangeSet, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, gutterLineClass, GutterMarker } from "@codemirror/view";
import { bookmarksIn, follow, onBookmarksChange, setBookmarks } from "../bookmarks";
import { getState } from "../store";
import { editors, fromBackup } from "./registry";

const show = StateEffect.define<number[]>();

const lineMark = Decoration.line({ class: "cm-bookmarked" });
const numberMark = new (class extends GutterMarker {
  elementClass = "cm-bookmarked";
})();

const starts = (state: EditorState, lines: number[]) => lines.filter((l) => l <= state.doc.lines).map((l) => state.doc.line(l).from);

const marked = StateField.define<number[]>({
  create: () => [],
  update(lines, tr) {
    for (const e of tr.effects) if (e.is(show)) return e.value;
    if (tr.annotation(fromBackup)) return lines;
    return tr.docChanged && lines.length ? follow(lines, tr.startState.doc, tr.changes, tr.state.doc, tr.isUserEvent("delete")) : lines;
  },
  provide: (f) => [
    EditorView.decorations.compute([f, "doc"], (s) => Decoration.set(starts(s, s.field(f)).map((at) => lineMark.range(at)))),
    gutterLineClass.compute([f, "doc"], (s) => RangeSet.of(starts(s, s.field(f)).map((at) => numberMark.range(at)))),
  ],
});

/** Added to every file editor. */
export function bookmarkMarks(path: string): Extension {
  return [
    marked.init(() => bookmarksIn(path)),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && u.startState.field(marked) !== u.state.field(marked)) setBookmarks(path, u.state.field(marked), true);
    }),
  ];
}

onBookmarksChange((path) => {
  for (const t of getState().tabs) {
    if (t.kind !== "file" || (path && t.path !== path)) continue;
    const view = editors.get(t.id);
    if (view?.state.field(marked, false)) view.dispatch({ effects: show.of(bookmarksIn(t.path)) });
  }
});
