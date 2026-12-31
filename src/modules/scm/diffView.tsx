// The two ways a diff is drawn, side by side or inline, for every tab that
// shows one (DiffTab.tsx, ../compare/CompareTab.tsx).

import { useState } from "react";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export type DiffLayout = "split" | "inline";
const LAYOUT_KEY = "perihelion.diffMode";

/** The layout you last chose, for every diff. */
export function useDiffLayout(): [DiffLayout, (l: DiffLayout) => void] {
  const [layout, setLayout] = useState<DiffLayout>(() => {
    try {
      return localStorage.getItem(LAYOUT_KEY) === "inline" ? "inline" : "split";
    } catch {
      return "split";
    }
  });
  return [
    layout,
    (l) => {
      setLayout(l);
      try {
        localStorage.setItem(LAYOUT_KEY, l);
      } catch {
        /* not critical */
      }
    },
  ];
}

export function LayoutSwitch({ layout, onChange }: { layout: DiffLayout; onChange: (l: DiffLayout) => void }) {
  return (
    <div className="seg" role="group" aria-label="Diff layout">
      <button className={layout === "split" ? "on" : ""} onClick={() => onChange("split")}>
        Side by side
      </button>
      <button className={layout === "inline" ? "on" : ""} onClick={() => onChange("inline")}>
        Inline
      </button>
    </div>
  );
}

export interface DiffViews {
  /** The old side; null when inline. */
  a: EditorView | null;
  b: EditorView;
  scroller: HTMLElement;
  destroy: () => void;
}

export function showDiff(parent: HTMLElement, d: { original: string; modified: string; layout: DiffLayout; a: Extension; b: Extension }): DiffViews {
  // Folding unchanged lines only helps when something changed.
  const collapse = d.original === d.modified ? {} : { collapseUnchanged: { margin: 3, minSize: 6 } };
  if (d.layout === "split") {
    const mv = new MergeView({ a: { doc: d.original, extensions: d.a }, b: { doc: d.modified, extensions: d.b }, parent, gutter: true, highlightChanges: true, ...collapse });
    return { a: mv.a, b: mv.b, scroller: mv.dom, destroy: () => mv.destroy() };
  }
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc: d.modified, extensions: [unifiedMergeView({ original: d.original, mergeControls: false, highlightChanges: true, ...collapse }), d.b] }),
  });
  return { a: null, b: view, scroller: view.scrollDOM, destroy: () => view.destroy() };
}
