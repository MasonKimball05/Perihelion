// Rainbow brackets: (), [] and {} coloured by how deeply they're nested, like
// VS Code's bracket pair colorization, with a closer that matches nothing in
// red. Brackets inside strings and comments don't count.
//
// The depth at any point depends on everything above it, so counting from
// the top of the file on every keystroke would cost more the longer the file.
// Instead the open brackets are saved every CHECKPOINT lines; after an edit
// only the stretch from the last good checkpoint to the bottom of the screen
// is counted again.

import { RangeSetBuilder, type EditorState, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { classHighlighter, highlightTree } from "@lezer/highlight";

const CHECKPOINT = 200;
const COLORS = 3; // cycles like VS Code: gold, purple, blue
const OPEN = "([{";
const CLOSE = ")]}";

const marks = Array.from({ length: COLORS }, (_, i) => Decoration.mark({ class: `cm-bracket-${i}` }));
const unmatched = Decoration.mark({ class: "cm-bracket-unmatched" });

/** Ranges inside strings and comments between `from` and `to`, sorted. */
export function skippedRanges(state: EditorState, from: number, to: number): [number, number][] {
  const out: [number, number][] = [];
  highlightTree(syntaxTree(state), classHighlighter, (a, b, cls) => {
    // string2: template literals, f-strings and regexes.
    if (/\btok-(string2?|comment)\b/.test(cls)) out.push([a, b]);
  }, from, to);
  return out;
}

/** One bracket found while scanning: where it is, and its colour (or -1 for unmatched). */
export interface BracketMark {
  pos: number;
  color: number;
}

/**
 * Walks `doc` from `from` to `to` starting with the open brackets in `stack`
 * (their characters, outermost first). Calls `atLine` with the stack at the
 * start of each line, and returns the brackets met. Pure, for the tests.
 */
export function scanBrackets(
  doc: Text,
  from: number,
  to: number,
  stack: string,
  skipped: [number, number][],
  atLine?: (line: number, stack: string) => void,
): { marks: BracketMark[]; stack: string } {
  const found: BracketMark[] = [];
  let s = stack;
  let skip = 0;
  let pos = from;
  const iter = doc.iterRange(from, to);
  for (let chunk = iter.next(); !chunk.done; chunk = iter.next()) {
    if (chunk.lineBreak) {
      pos += chunk.value.length;
      atLine?.(doc.lineAt(pos).number, s);
      continue;
    }
    const text = chunk.value;
    for (let i = 0; i < text.length; i++, pos++) {
      const ch = text[i];
      const o = OPEN.indexOf(ch);
      const c = o < 0 ? CLOSE.indexOf(ch) : -1;
      if (o < 0 && c < 0) continue;
      while (skip < skipped.length && skipped[skip][1] <= pos) skip++;
      if (skip < skipped.length && skipped[skip][0] <= pos) continue;
      if (o >= 0) {
        found.push({ pos, color: s.length % COLORS });
        s += ch;
      } else {
        // Close the nearest matching opener, dropping any left open inside it,
        // so one stray bracket doesn't turn everything after it red.
        const at = s.lastIndexOf(OPEN[c]);
        if (at < 0) {
          found.push({ pos, color: -1 });
        } else {
          s = s.slice(0, at);
          found.push({ pos, color: s.length % COLORS });
        }
      }
    }
  }
  return { marks: found, stack: s };
}

class BracketColors {
  decorations: DecorationSet = Decoration.none;
  /** Line number (1, 1+CHECKPOINT, …) → the open brackets at its start. */
  checkpoints = new Map<number, string>([[1, ""]]);

  constructor(view: EditorView) {
    this.build(view);
  }

  update(u: ViewUpdate) {
    if (u.docChanged) {
      // Checkpoints after the first change are stale.
      let first = Infinity;
      u.changes.iterChangedRanges((fromA) => (first = Math.min(first, fromA)));
      const line = u.startState.doc.lineAt(Math.min(first, u.startState.doc.length)).number;
      for (const n of [...this.checkpoints.keys()]) if (n > line) this.checkpoints.delete(n);
    }
    const parsed = syntaxTree(u.state) !== syntaxTree(u.startState);
    // More of the file parsed: strings and comments it hadn't seen may change the counts.
    if (parsed && !u.docChanged) this.checkpoints = new Map([[1, ""]]);
    if (u.docChanged || u.viewportChanged || parsed) this.build(u.view);
  }

  build(view: EditorView) {
    const { state } = view;
    const doc = state.doc;
    const { from: vFrom, to: vTo } = view.viewport;
    // The last checkpoint at or before the top of the screen.
    const topLine = doc.lineAt(vFrom).number;
    let start = 1;
    for (const n of this.checkpoints.keys()) if (n <= topLine && n > start) start = n;
    const startPos = doc.line(start).from;
    const skipped = skippedRanges(state, startPos, vTo);
    const { marks: found } = scanBrackets(doc, startPos, vTo, this.checkpoints.get(start) ?? "", skipped, (line, stack) => {
      if ((line - 1) % CHECKPOINT === 0) this.checkpoints.set(line, stack);
    });
    const builder = new RangeSetBuilder<Decoration>();
    for (const m of found) if (m.pos >= vFrom) builder.add(m.pos, m.pos + 1, m.color < 0 ? unmatched : marks[m.color]);
    this.decorations = builder.finish();
  }
}

const theme = EditorView.baseTheme({
  // Each colour also covers the syntax-highlight span inside it, which would
  // otherwise win (it's the innermost element) and paint every bracket alike.
  ".cm-bracket-0, .cm-bracket-0 *": { color: "var(--warning) !important" },
  ".cm-bracket-1, .cm-bracket-1 *": { color: "var(--num) !important" }, // not --kw: often red, like an error
  ".cm-bracket-2, .cm-bracket-2 *": { color: "var(--fn) !important" },
  ".cm-bracket-unmatched, .cm-bracket-unmatched *": { color: "var(--error) !important" },
});

/** One shared instance, so turning the setting off and on again doesn't make a new plugin. */
export const bracketColors: Extension = [ViewPlugin.fromClass(BracketColors, { decorations: (v) => v.decorations }), theme];
