// Blame in the editor: a toggleable gutter showing who last changed each run
// of lines and when, a hover card with the full commit (Show this commit,
// Copy SHA), and an optional GitLens-style note at the end of the cursor's
// line ("gitLineBlame": true in settings.json).
//
// The blame comes from src-tauri/src/blame.rs (cached there per file + HEAD +
// mtime). In the editor it's a set of points, one per line start, mapped
// through your edits: lines you type afresh simply have no blame until the
// file is saved and blamed again (every git status refresh re-asks).

import { Compartment, RangeSet, RangeSetBuilder, RangeValue, StateEffect, StateField, type Extension, type Text } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, ViewPlugin, WidgetType, gutter, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { getState, subscribe, toast } from "../../store";
import { timeAgo } from "../repos/flags";
import { getScm, onScmChange } from "./state";
import { showCommit } from "./showCommit";

export interface BlameCommit {
  sha: string;
  author: string;
  email: string;
  time: number;
  summary: string;
  uncommitted: boolean;
  previousPath: string | null;
}

interface Blame {
  commits: BlameCommit[];
  runs: { start: number; count: number; commit: number }[];
}

export interface CommitDetails {
  sha: string;
  author: string;
  email: string;
  time: number;
  message: string;
}

// ---------------- state in each editor ----------------

class LineMark extends RangeValue {
  constructor(readonly commit: number) {
    super();
  }
  eq(other: RangeValue) {
    return other instanceof LineMark && other.commit === this.commit;
  }
}
LineMark.prototype.point = true;

interface BlameData {
  top: string;
  path: string;
  commits: BlameCommit[];
  marks: RangeSet<LineMark>;
  /** Oldest and newest commit times, for the age shading. */
  range: [number, number];
  /** Why there's no blame ("This file isn't committed yet."). */
  note: string | null;
}

const setBlame = StateEffect.define<BlameData | null>();
const redraw = StateEffect.define<null>();

const blameField = StateField.define<BlameData | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setBlame)) return e.value;
    return value && tr.docChanged ? { ...value, marks: value.marks.map(tr.changes) } : value;
  },
});

function toData(b: Blame, doc: Text, top: string, path: string): BlameData {
  const builder = new RangeSetBuilder<LineMark>();
  const marks = b.commits.map((_, i) => new LineMark(i));
  for (const r of b.runs) {
    for (let n = r.start; n < r.start + r.count && n <= doc.lines; n++) {
      const from = doc.line(n).from;
      builder.add(from, from, marks[r.commit]);
    }
  }
  const times = b.commits.filter((c) => !c.uncommitted).map((c) => c.time);
  return { top, path, commits: b.commits, marks: builder.finish(), range: [Math.min(...times), Math.max(...times)], note: null };
}

/** The commit that last changed the line starting at `pos`, if known. */
function commitAt(d: BlameData, pos: number): BlameCommit | null {
  let found: BlameCommit | null = null;
  d.marks.between(pos, pos, (from, _to, v) => {
    if (from === pos) {
      found = d.commits[v.commit];
      return false;
    }
  });
  return found;
}

/** Blame for the cursor's line in a view, for commands. */
export function blameAtCursor(view: EditorView): { data: BlameData; commit: BlameCommit } | null {
  const d = view.state.field(blameField, false);
  if (!d) return null;
  const c = commitAt(d, view.state.doc.lineAt(view.state.selection.main.head).from);
  return c ? { data: d, commit: c } : null;
}

// ---------------- the switches ----------------

const KEY = "perihelion.blameGutter";
let gutterOn = (() => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
})();
const lineBlameOn = () => getState().settings.gitLineBlame === true;
const gutterSlot = new Compartment();
const loaders = new Set<Loader>();

export const isBlameOn = () => gutterOn;

/** Shows or hides the blame gutter in every editor. */
export function toggleBlame(on = !gutterOn) {
  gutterOn = on;
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* not critical */
  }
  for (const l of loaders) {
    l.load();
  }
}

/** Asks for fresh blame in every open editor (after a save, commit, checkout…). */
export function reloadBlame() {
  loaders.forEach((l) => l.load());
}
onScmChange(reloadBlame);

// Settings changed: the line note may have been switched on or off.
let lastLine = lineBlameOn();
subscribe(() => {
  if (lineBlameOn() === lastLine) return;
  lastLine = lineBlameOn();
  for (const l of loaders) {
    l.load();
    l.view.dispatch({ effects: redraw.of(null) });
  }
});

class Loader {
  private seq = 0;
  /** Whether this editor currently has the blame gutter. */
  private shown = false;
  constructor(
    readonly view: EditorView,
    readonly path: string,
  ) {
    loaders.add(this);
    this.load();
  }

  /**
   * The gutter only goes on files inside a git repository, so a non-repo file
   * (or one outside the open repo) doesn't get an empty column. Deferred: the
   * first call happens while CodeMirror is still constructing the view, when
   * dispatching isn't allowed.
   */
  private showGutter(on: boolean) {
    if (this.shown === on) return;
    this.shown = on;
    queueMicrotask(() => {
      if (loaders.has(this)) this.view.dispatch({ effects: gutterSlot.reconfigure(on ? blameGutter : []) });
    });
  }

  async load(force = false) {
    const top = getScm()?.top;
    const inRepo = !!top && this.path.startsWith(top + "/");
    this.showGutter(gutterOn && inRepo);
    if (!force && !gutterOn && !lineBlameOn()) return;
    if (!top || !inRepo) return;
    // Unsaved edits: the blame of the file on disk wouldn't line up. Keep the
    // current (mapped) blame until the next save.
    const tab = getState().tabs.find((t) => t.kind === "file" && t.path === this.path);
    if (tab?.kind === "file" && tab.dirty) return;
    const rel = this.path.slice(top.length + 1);
    const doc = this.view.state.doc;
    const id = ++this.seq;
    let data: BlameData;
    try {
      data = toData(await invoke<Blame>("scm_blame", { top, path: rel }), doc, top, rel);
    } catch (e) {
      data = { top, path: rel, commits: [], marks: RangeSet.empty, range: [0, 0], note: String(e) };
    }
    if (id !== this.seq || !loaders.has(this) || this.view.state.doc !== doc) return;
    this.view.dispatch({ effects: setBlame.of(data) });
  }

  destroy() {
    loaders.delete(this);
  }
}

// ---------------- the gutter ----------------

class BlameMarker extends GutterMarker {
  constructor(
    readonly commit: BlameCommit | null,
    readonly first: boolean,
    readonly heat: number,
    readonly note: string | null = null,
  ) {
    super();
  }
  eq(o: BlameMarker) {
    return o.commit === this.commit && o.first === this.first && o.note === this.note;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "blame-mark" + (this.first ? " first" : "") + (!this.commit || this.commit.uncommitted ? " uncommitted" : "");
    el.style.setProperty("--heat", String(Math.round(this.heat * 100)) + "%");
    if (this.note) {
      el.textContent = this.note;
      el.title = this.note;
      return el;
    }
    if (!this.first) return el;
    const c = this.commit;
    const who = document.createElement("span");
    who.className = "blame-who";
    const when = document.createElement("span");
    when.className = "blame-when";
    if (!c || c.uncommitted) {
      who.textContent = "Not committed yet";
    } else {
      who.textContent = c.author;
      when.textContent = timeAgo(c.time);
    }
    el.append(who, when);
    return el;
  }
}

const spacer = new BlameMarker({ sha: "", author: "Mmmmmmmmmmmmmmmm", email: "", time: 0, summary: "", uncommitted: false, previousPath: null }, true, 0);

const blameGutter: Extension = [
  gutter({
    class: "cm-blame-gutter",
    lineMarker(view, line) {
      const d = view.state.field(blameField, false);
      if (!d) return null;
      if (d.note) return line.from === 0 ? new BlameMarker(null, true, 0, d.note.includes("isn't committed") ? "Not committed yet" : "No blame") : null;
      const c = commitAt(d, line.from);
      // The empty "line" after a final newline isn't a line of the file.
      if (!c && line.from === view.state.doc.length && line.length === 0) return null;
      const prev = line.from > 0 ? commitAt(d, view.state.doc.lineAt(line.from - 1).from) : undefined;
      const [lo, hi] = d.range;
      const heat = c && !c.uncommitted && hi > lo ? (c.time - lo) / (hi - lo) : 1;
      return new BlameMarker(c, c !== prev, heat);
    },
    lineMarkerChange: (u) => u.transactions.some((t) => t.effects.some((e) => e.is(setBlame))),
    initialSpacer: () => spacer,
    domEventHandlers: {
      mouseover(view, line, event) {
        const d = view.state.field(blameField, false);
        const c = d && commitAt(d, line.from);
        if (d && c) card.hoverOn(event.target as HTMLElement, d, c);
        return false;
      },
      mouseout() {
        card.hoverOff();
        return false;
      },
      mousedown(view, line, event) {
        const d = view.state.field(blameField, false);
        const c = d && commitAt(d, line.from);
        if (d && c) card.show(event.target as HTMLElement, d, c);
        return true;
      },
    },
  }),
];

// ---------------- the current line's note ----------------

class LineNote extends WidgetType {
  constructor(
    readonly text: string,
    readonly data: BlameData,
    readonly commit: BlameCommit,
  ) {
    super();
  }
  eq(o: LineNote) {
    return o.text === this.text;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-line-blame";
    el.textContent = this.text;
    el.onmouseenter = () => card.hoverOn(el, this.data, this.commit);
    el.onmouseleave = () => card.hoverOff();
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

function lineNoteText(c: BlameCommit): string {
  if (c.uncommitted) return "You • Uncommitted changes";
  return `${c.author}, ${timeAgo(c.time)} • ${c.summary}`;
}

const lineBlame = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.selectionSet || u.docChanged || u.focusChanged || u.transactions.some((t) => t.effects.some((e) => e.is(setBlame) || e.is(redraw)))) {
        this.decorations = this.build(u.view);
      }
    }
    build(view: EditorView): DecorationSet {
      if (!lineBlameOn()) return Decoration.none;
      const d = view.state.field(blameField, false);
      const sel = view.state.selection.main;
      if (!d || !sel.empty) return Decoration.none;
      const line = view.state.doc.lineAt(sel.head);
      const c = commitAt(d, line.from);
      // A line edited since the last save has moved on from its blame.
      if (!c) return Decoration.none;
      return Decoration.set([Decoration.widget({ widget: new LineNote(lineNoteText(c), d, c), side: 1 }).range(line.to)]);
    }
  },
  { decorations: (v) => v.decorations },
);

// ---------------- the hover card ----------------

const detailsCache = new Map<string, Promise<CommitDetails>>();
function details(top: string, sha: string): Promise<CommitDetails> {
  let p = detailsCache.get(sha);
  if (!p) {
    p = invoke<CommitDetails>("scm_commit_details", { top, sha });
    p.catch(() => detailsCache.delete(sha));
    detailsCache.set(sha, p);
  }
  return p;
}

function fullDate(t: number) {
  return new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

const card = new (class {
  el: HTMLDivElement | null = null;
  timer = 0;
  sha = "";

  hoverOn(anchor: HTMLElement, d: BlameData, c: BlameCommit) {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.show(anchor, d, c), this.el ? 80 : 450);
  }
  hoverOff() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.hide(), 250);
  }
  hide() {
    this.el?.remove();
    this.el = null;
    this.sha = "";
  }

  show(anchor: HTMLElement, d: BlameData, c: BlameCommit) {
    clearTimeout(this.timer);
    if (this.el && this.sha === c.sha) return;
    this.hide();
    this.sha = c.sha;
    const el = document.createElement("div");
    el.className = "blame-card";
    el.onmouseenter = () => clearTimeout(this.timer);
    el.onmouseleave = () => this.hoverOff();
    const head = document.createElement("div");
    head.className = "blame-card-head";
    const msg = document.createElement("div");
    msg.className = "blame-card-msg";
    if (c.uncommitted) {
      head.textContent = "Not committed yet";
      msg.textContent = "These lines changed since the last commit. Commit them to give them a history.";
      el.append(head, msg);
    } else {
      const who = document.createElement("strong");
      who.textContent = c.author;
      const when = document.createElement("span");
      when.className = "muted";
      when.textContent = ` ${timeAgo(c.time)} · ${fullDate(c.time)}`;
      head.append(who, when);
      msg.textContent = c.summary;
      details(d.top, c.sha)
        .then((x) => {
          if (this.sha === c.sha) msg.textContent = x.message;
        })
        .catch(() => {});
      const foot = document.createElement("div");
      foot.className = "blame-card-foot";
      const sha = document.createElement("code");
      sha.textContent = c.sha.slice(0, 10);
      sha.title = c.sha;
      const show = document.createElement("button");
      show.textContent = "Show this commit";
      show.onclick = () => {
        this.hide();
        showCommit(d.top, c.sha, d.path, c.previousPath);
      };
      const copy = document.createElement("button");
      copy.textContent = "Copy SHA";
      copy.onclick = () => {
        navigator.clipboard.writeText(c.sha).then(
          () => toast(`Copied ${c.sha.slice(0, 10)}`),
          () => toast("Couldn't copy to the clipboard.", "error"),
        );
        this.hide();
      };
      foot.append(sha, show, copy);
      el.append(head, msg, foot);
    }
    document.body.append(el);
    // Next to the anchor, kept on screen.
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    el.style.top = `${r.bottom + 4 + h > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4}px`;
    this.el = el;
  }
})();

// Clicking anywhere else, or pressing Escape, closes the card.
addEventListener("mousedown", (e) => {
  if (card.el && !card.el.contains(e.target as Node) && !(e.target as HTMLElement).closest?.(".cm-blame-gutter")) card.hide();
});
addEventListener("keydown", (e) => {
  if (e.key === "Escape") card.hide();
});

/** Opens the hover card for the cursor's line (a command). */
export async function showBlameCardAtCursor(view: EditorView) {
  if (!blameAtCursor(view)) await [...loaders].find((l) => l.view === view)?.load(true);
  const b = blameAtCursor(view);
  if (!b) return toast("No blame for this line (is the file committed and saved?).");
  const pos = view.coordsAtPos(view.state.selection.main.head);
  const anchor = document.createElement("div");
  Object.assign(anchor.style, { position: "fixed", left: `${pos?.left ?? 100}px`, top: `${pos?.top ?? 100}px`, height: `${(pos?.bottom ?? 0) - (pos?.top ?? 0)}px`, width: "1px" });
  document.body.append(anchor);
  card.show(anchor, b.data, b.commit);
  anchor.remove();
}

/** Everything a file editor needs for blame. */
export function blameExtension(path: string): Extension {
  // Starts without the gutter; the loader adds it once it knows the file is in a repo.
  return [blameField, gutterSlot.of([]), ViewPlugin.define((view) => new Loader(view, path)), lineBlame];
}
