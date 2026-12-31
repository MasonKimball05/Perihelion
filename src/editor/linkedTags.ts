// Renaming an HTML or JSX tag renames its other half. While the cursor is in a
// tag's name, both names are kept as a pair, and what you type in one goes into
// the other in the same step (so one undo takes back both).

import { syntaxTree } from "@codemirror/language";
import { EditorState, StateField, Transaction, type Extension, type TransactionSpec } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

interface Range {
  from: number;
  to: number;
}
interface Pair {
  here: Range;
  other: Range;
}

const NAME = /^[\w:.-]*$/;
const NAME_NODE = /^(TagName|JSXIdentifier|JSXBuiltin|JSXMemberExpression|JSXNamespacedName)$/;
const OPEN = /^(JSX)?OpenTag$/;
const CLOSE = /^(JSX)?CloseTag$/;

const nameIn = (tag: SyntaxNode | null): Range | null => {
  const name = tag?.firstChild?.nextSibling;
  return name && NAME_NODE.test(name.name) ? { from: name.from, to: name.to } : null;
};

/** The two names of the element whose tag the cursor is in, when it has both and they agree. */
export function tagPair(state: EditorState, pos: number): Pair | null {
  for (const side of [-1, 1] as const) {
    for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) {
      if (!OPEN.test(n.name) && !CLOSE.test(n.name)) continue;
      const element = n.parent;
      const open = element?.firstChild;
      const close = element?.lastChild;
      if (!open || !close || !OPEN.test(open.name) || !CLOSE.test(close.name)) break;
      const [a, b] = [nameIn(open), nameIn(close)];
      if (!a || !b || state.sliceDoc(a.from, a.to) !== state.sliceDoc(b.from, b.to)) break;
      const [here, other] = OPEN.test(n.name) ? [a, b] : [b, a];
      if (pos >= here.from && pos <= here.to) return { here, other };
      break;
    }
  }
  return null;
}

const within = (r: Range, pos: number) => pos >= r.from && pos <= r.to;

const pair = StateField.define<Pair | null>({
  create: () => null,
  update(was, tr) {
    if (!tr.docChanged && !tr.selection) return was;
    const { main, ranges } = tr.state.selection;
    if (ranges.length > 1) return null;
    if (was) {
      const move = (r: Range): Range => ({ from: tr.changes.mapPos(r.from, -1), to: tr.changes.mapPos(r.to, 1) });
      const now = tr.docChanged ? { here: move(was.here), other: move(was.other) } : was;
      // Held on to while you're in it, as the tag isn't one while its name is empty.
      const text = tr.state.sliceDoc(now.here.from, now.here.to);
      if (within(now.here, main.from) && within(now.here, main.to) && NAME.test(text) && text === tr.state.sliceDoc(now.other.from, now.other.to)) return now;
    }
    const found = tagPair(tr.state, main.head);
    return found && within(found.here, main.anchor) ? found : null;
  },
});

/** Adds to an edit inside one name the same edit in the other. */
const mirror = EditorState.transactionFilter.of((tr): Transaction | readonly TransactionSpec[] => {
  // Only what you type, paste or delete: not undo, a formatter, or the same file in another group.
  if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr;
  const p = tr.startState.field(pair, false);
  if (!p) return tr;
  const same: { from: number; to: number; insert: string }[] = [];
  let ok = true;
  tr.changes.iterChanges((from, to, _a, _b, text) => {
    const insert = text.toString();
    if (from < p.here.from || to > p.here.to || !NAME.test(insert)) ok = false;
    else same.push({ from: from - p.here.from + p.other.from, to: to - p.here.from + p.other.from, insert });
  });
  return ok && same.length ? [tr, { changes: same }] : tr;
});

export const linkedTags: Extension = [pair, mirror];
