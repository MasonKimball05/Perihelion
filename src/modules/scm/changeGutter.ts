// Change markers in the editor: a thin bar beside lines added (green) or
// changed (blue) since the staged copy, and a small wedge where lines were
// deleted. Click one to peek at the change: the old lines, plus Stage this
// change, Revert it (in the editor, so ⌘Z undoes it) and Open the diff.
//
// The comparison is with the index (what `git diff` shows), against the
// editor's live text, so markers follow your typing. Staging needs the file
// saved, because git stages what's on disk.

import { StateEffect, StateField, Text, type ChangeDesc, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, ViewPlugin, WidgetType, gutter, type DecorationSet } from "@codemirror/view";
import { Chunk } from "@codemirror/merge";
import { getState, toast } from "../../store";
import { openView } from "../../workspace";
import { basename } from "../../api";
import { chunkSelection, fingerprint } from "./hunks";
import { applyLines, getScm, onScmChange, refreshScm, versions } from "./state";
import { displayBinding } from "../../keys";

interface Changes {
  top: string;
  rel: string;
  /** The staged copy of the file. */
  index: Text;
  indexText: string;
  /** The file on disk when the staged copy was read: what git would stage. */
  diskText: string;
  chunks: readonly Chunk[];
}

const setChanges = StateEffect.define<Changes | null>();
const setPeek = StateEffect.define<number | null>();

/**
 * Maps a chunk position through an edit. A chunk that runs to the end of the
 * file ends one past the last character (that's how @codemirror/merge marks
 * "through the final line"), which ChangeDesc.mapPos rejects; keep that
 * overhang instead of throwing, which would cancel the keystroke.
 */
export function mapChunkPos(changes: ChangeDesc, pos: number, assoc: -1 | 1): number {
  const len = changes.length;
  return pos > len ? changes.mapPos(len, assoc) + (pos - len) : changes.mapPos(pos, assoc);
}

/** A chunk's place in the editor after an edit, until the next recompute. */
export function mapChunk(c: Chunk, changes: ChangeDesc): Chunk {
  const from = mapChunkPos(changes, c.fromB, -1);
  return new Chunk(c.changes, c.fromA, c.toA, from, Math.max(from, mapChunkPos(changes, c.toB, 1)));
}

const changesField = StateField.define<Changes | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setChanges)) return e.value;
    // Between recomputes, keep markers roughly in place.
    if (!v || !tr.docChanged) return v;
    return {
      ...v,
      chunks: v.chunks.map((c) => mapChunk(c, tr.changes)),
    };
  },
});

/** The chunk being peeked at, by its start in the editor. */
const peekField = StateField.define<number | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setPeek)) return e.value;
    return v === null ? null : tr.docChanged ? mapChunkPos(tr.changes, v, 1) : v;
  },
});

// ---------------- markers ----------------

class Bar extends GutterMarker {
  constructor(readonly kind: "added" | "modified" | "deleted") {
    super();
  }
  eq(o: Bar) {
    return o.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = `change-bar ${this.kind}`;
    return el;
  }
}
const BARS = { added: new Bar("added"), modified: new Bar("modified"), deleted: new Bar("deleted") };

/** The chunk a line belongs to (a pure deletion belongs to the line it's drawn on). */
function chunkForLine(doc: Text, chunks: readonly Chunk[], lineFrom: number): Chunk | null {
  for (const c of chunks) {
    if (c.fromB === c.toB) {
      if (doc.lineAt(Math.min(c.fromB, doc.length)).from === lineFrom) return c;
    } else if (lineFrom >= c.fromB && lineFrom < c.toB) return c;
  }
  return null;
}

const changeGutter = gutter({
  class: "cm-change-gutter",
  lineMarker(view, line) {
    const ch = view.state.field(changesField, false);
    const c = ch && chunkForLine(view.state.doc, ch.chunks, line.from);
    if (!c) return null;
    if (c.fromB === c.toB) return BARS.deleted;
    return c.fromA === c.toA ? BARS.added : BARS.modified;
  },
  lineMarkerChange: (u) => u.transactions.some((t) => t.effects.some((e) => e.is(setChanges))),
  domEventHandlers: {
    mousedown(view, line) {
      const ch = view.state.field(changesField, false);
      const c = ch && chunkForLine(view.state.doc, ch.chunks, line.from);
      if (!c) return false;
      const open = view.state.field(peekField) === c.fromB;
      view.dispatch({ effects: setPeek.of(open ? null : c.fromB) });
      return true;
    },
  },
});

// ---------------- the peek ----------------

function isDirty(path: string) {
  const t = getState().tabs.find((x) => x.kind === "file" && x.path === path);
  return t?.kind === "file" && t.dirty;
}

class Peek extends WidgetType {
  constructor(
    readonly path: string,
    readonly ch: Changes,
    readonly chunk: Chunk,
  ) {
    super();
  }
  eq(o: Peek) {
    return o.chunk.fromA === this.chunk.fromA && o.chunk.toA === this.chunk.toA && o.chunk.fromB === this.chunk.fromB && o.ch.indexText === this.ch.indexText;
  }
  toDOM(view: EditorView) {
    const { ch, chunk } = this;
    const el = document.createElement("div");
    el.className = "change-peek";
    const bar = document.createElement("div");
    bar.className = "change-peek-bar";
    const label = document.createElement("span");
    const removed = chunk.toA > chunk.fromA ? ch.index.sliceString(chunk.fromA, Math.min(chunk.toA, ch.index.length)).replace(/\n$/, "") : "";
    const nOld = removed ? removed.split("\n").length : 0;
    const nNew = chunk.toB > chunk.fromB ? view.state.doc.sliceString(chunk.fromB, Math.min(chunk.toB, view.state.doc.length)).replace(/\n$/, "").split("\n").length : 0;
    label.textContent = nOld && nNew ? `Changed ${nNew} line${nNew > 1 ? "s" : ""} (was ${nOld})` : nNew ? `Added ${nNew} line${nNew > 1 ? "s" : ""}` : `Deleted ${nOld} line${nOld > 1 ? "s" : ""}`;
    const btn = (text: string, title: string, run: () => void, cls = "") => {
      const b = document.createElement("button");
      b.textContent = text;
      b.title = title;
      b.className = cls;
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = run;
      return b;
    };
    const close = () => view.dispatch({ effects: setPeek.of(null) });
    const stage = btn("Stage", "Stage just this change", () => stageChunk(view, this.path, ch, chunk), "primary");
    const revert = btn("Revert", `Put the staged version of these lines back in the editor (${displayBinding("Mod-z")} undoes it)`, () => revertChunk(view, ch, chunk));
    const diff = btn("Open diff", "Open this file's diff", () => {
      close();
      const s = getScm();
      const unstaged = s?.changes.find((c) => c.path === ch.rel);
      openView("scm.diff", `${basename(ch.rel)} (Working Tree)`, { top: ch.top, path: ch.rel, staged: "0", status: unstaged?.status ?? "M" });
    });
    const x = btn("×", "Close", close, "close");
    bar.append(label, stage, revert, diff, x);
    el.append(bar);
    if (removed) {
      const pre = document.createElement("pre");
      pre.className = "change-peek-old";
      pre.textContent = removed;
      el.append(pre);
    }
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

function stageChunk(view: EditorView, path: string, ch: Changes, chunk: Chunk) {
  if (isDirty(path)) return toast("Save the file first: git stages what's on disk.");
  const sel = chunkSelection(chunk, ch.index, view.state.doc);
  applyLines(ch.rel, "stage", sel, fingerprint(ch.indexText, ch.diskText))
    .then(() => (view.dispatch({ effects: setPeek.of(null) }), toast("Staged that change.")))
    .catch((e) => toast(String(e).replace(/^Error: /, ""), "error"));
}

function revertChunk(view: EditorView, ch: Changes, chunk: Chunk) {
  view.dispatch({
    changes: { from: chunk.fromB, to: Math.min(chunk.toB, view.state.doc.length), insert: revertText(ch.index, chunk, view.state.doc) },
    effects: setPeek.of(null),
    userEvent: "input.revert",
  });
}

// ---------------- commands (at the cursor) ----------------

function chunkAtCursor(view: EditorView): { ch: Changes; chunk: Chunk } | null {
  const ch = view.state.field(changesField, false);
  if (!ch) return null;
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const chunk = chunkForLine(view.state.doc, ch.chunks, line.from);
  return chunk ? { ch, chunk } : null;
}

/** Moves the cursor to the next (or previous) change, wrapping around, and peeks at it. */
export async function gotoChange(view: EditorView, dir: 1 | -1) {
  await loaded(view);
  const ch = view.state.field(changesField, false);
  if (!ch?.chunks.length) return toast("No changes since the staged copy in this file.");
  const doc = view.state.doc;
  const here = doc.lineAt(view.state.selection.main.head).from;
  const starts = ch.chunks.map((c) => doc.lineAt(Math.min(c.fromB, doc.length)).from);
  const pick = dir > 0 ? (starts.find((p) => p > here) ?? starts[0]) : ([...starts].reverse().find((p) => p < here) ?? starts[starts.length - 1]);
  const chunk = ch.chunks[starts.indexOf(pick)];
  view.dispatch({ selection: { anchor: pick }, effects: [setPeek.of(chunk.fromB), EditorView.scrollIntoView(pick, { y: "center" })] });
}

export async function stageChangeAtCursor(view: EditorView, path: string) {
  await loaded(view);
  const at = chunkAtCursor(view);
  if (!at) return toast("The cursor isn't on a changed line.");
  stageChunk(view, path, at.ch, at.chunk);
}

export async function revertChangeAtCursor(view: EditorView) {
  await loaded(view);
  const at = chunkAtCursor(view);
  if (!at) return toast("The cursor isn't on a changed line.");
  revertChunk(view, at.ch, at.chunk);
}

/**
 * The staged text for a chunk's lines, to put back in place of the editor's.
 * Chunk ends may sit one past the end of a document; clamp and keep the
 * line break structure of the editor's side.
 */
export function revertText(index: Text, chunk: { fromA: number; toA: number; fromB: number; toB: number }, doc: Text): string {
  const old = index.sliceString(chunk.fromA, Math.min(chunk.toA, index.length));
  // The editor range stops at doc.length when the chunk runs to the end, so
  // it has no trailing newline to replace; drop the old side's to match.
  return chunk.toB > doc.length && old.endsWith("\n") ? old.slice(0, -1) : chunk.toA > index.length && chunk.toB <= doc.length ? old + "\n" : old;
}

function peekDecorations(path: string) {
  return EditorView.decorations.compute([peekField, changesField], (state): DecorationSet => {
    const at = state.field(peekField);
    const ch = state.field(changesField);
    if (at === null || !ch) return Decoration.none;
    const chunk = ch.chunks.find((c) => c.fromB === at);
    if (!chunk) return Decoration.none;
    const end = chunk.toB > chunk.fromB ? Math.min(chunk.endB, state.doc.length) : Math.min(chunk.fromB, state.doc.length);
    const line = state.doc.lineAt(end);
    return Decoration.set([Decoration.widget({ widget: new Peek(path, ch, chunk), block: true, side: 1 }).range(line.to)]);
  });
}

// ---------------- keeping it up to date ----------------

const loaders = new Set<{ view: EditorView; load: () => Promise<void> }>();
/** Each editor's latest load, so commands can wait for the markers. */
const pending = new WeakMap<EditorView, Promise<void>>();
const reload = (l: { view: EditorView; load: () => Promise<void> }) => pending.set(l.view, l.load());
async function loaded(view: EditorView) {
  // Straight after startup git status may not have been read yet.
  if (getScm() === undefined) await refreshScm();
  await pending.get(view);
}
onScmChange(() => loaders.forEach(reload));

function loader(path: string) {
  return ViewPlugin.define((view) => {
    let index: { top: string; rel: string; text: string; disk: string; doc: Text } | null = null;
    let timer = 0;
    let seq = 0;
    const recompute = () => {
      if (!index) return view.dispatch({ effects: setChanges.of(null) });
      const chunks = Chunk.build(index.doc, view.state.doc);
      view.dispatch({ effects: setChanges.of({ top: index.top, rel: index.rel, index: index.doc, indexText: index.text, diskText: index.disk, chunks }) });
    };
    const self = {
      view,
      async load() {
        const s = getScm();
        if (!s || !path.startsWith(s.top + "/")) return;
        const rel = path.slice(s.top.length + 1);
        const id = ++seq;
        // Untracked or conflicted files have no staged copy to compare with.
        const untracked = s.changes.some((c) => c.path === rel && c.status === "U") || s.conflicts.some((c) => c.path === rel);
        if (untracked) {
          index = null;
        } else {
          try {
            const v = await versions(s.top, rel, false);
            if (id !== seq) return;
            // Split like the editor does (CRLF files show as plain lines there too).
            index = v.note ? null : { top: s.top, rel, text: v.original, disk: v.modified, doc: Text.of(v.original.split(/\r\n?|\n/)) };
          } catch {
            index = null;
          }
        }
        if (id === seq && loaders.has(self)) recompute();
      },
    };
    loaders.add(self);
    reload(self);
    return {
      update(u) {
        if (u.docChanged && index) {
          clearTimeout(timer);
          timer = window.setTimeout(recompute, 300);
        }
      },
      destroy() {
        clearTimeout(timer);
        loaders.delete(self);
      },
    };
  });
}

/** Change markers for a file editor. */
export function changeGutterExtension(path: string): Extension {
  return [changesField, peekField, changeGutter, peekDecorations(path), loader(path)];
}
