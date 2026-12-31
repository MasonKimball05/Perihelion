// The box above the lines you picked, and the new version shown in the text:
// lines that would go are red, lines that would come are green below them. The
// file itself only changes when you accept, in one step you can undo.

import { language, highlightingFor } from "@codemirror/language";
import { EditorState, StateEffect, StateField, Transaction, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import { highlightTree } from "@lezer/highlight";
import { languageFor } from "../../editor/languages";
import { getState, toast } from "../../store";
import { askFor, available, type Asked, type Who } from "./ask";
import { changedLines, codeIn, sameIndent, type Change } from "./proposal";

const LAST = "perihelion.editHere.who";
/** Lines of the file a local model sees on each side. */
const AROUND = 60;
const MOST_LINES = 600;

interface Shown {
  box: Box;
  from: number;
  to: number;
  changes: Change[] | null;
}

const show = StateEffect.define<Shown | null>();
const redLine = Decoration.line({ class: "edit-here-old" });

const field = StateField.define<Shown | null>({
  create: () => null,
  update(value, tr) {
    if (value && tr.docChanged) value = { ...value, from: tr.changes.mapPos(value.from, 1), to: tr.changes.mapPos(value.to, -1) };
    for (const e of tr.effects) if (e.is(show)) value = e.value;
    return value;
  },
  provide: (f) =>
    EditorView.decorations.compute([f, "doc"], (state): DecorationSet => {
      const s = state.field(f);
      if (!s || s.to > state.doc.length || s.from > s.to) return Decoration.none;
      const out: Range<Decoration>[] = [Decoration.widget({ widget: new BoxWidget(s.box), block: true, side: -1 }).range(state.doc.lineAt(s.from).from)];
      for (const c of s.changes ?? []) {
        const [from, to] = [s.from + c.from, s.from + c.to];
        const goes = c.to > c.from || (c.added !== null && state.doc.lineAt(from).length === 0 && s.from === s.to);
        if (goes) for (let at = from; at <= to; at = state.doc.lineAt(at).to + 1) out.push(redLine.range(state.doc.lineAt(at).from));
        // New lines go under the ones they replace. Ones that replace nothing go before the line that's there.
        const atEnd = !goes && c.from >= s.to - s.from;
        if (c.added !== null) out.push(Decoration.widget({ widget: new NewLines(c.added), block: true, side: goes || atEnd ? 1 : -1 }).range(goes ? state.doc.lineAt(to).to : atEnd ? s.to : from));
      }
      return Decoration.set(out, true);
    }),
});

/** An editor that closes takes its question with it. */
const stopWithEditor = ViewPlugin.define((view) => ({ destroy: () => view.state.field(field, false)?.box.stop() }));

/** Lines someone else changed meanwhile can't be replaced by an answer about the old ones. */
const watch = EditorView.updateListener.of((u) => {
  const s = u.state.field(field, false);
  if (!u.docChanged || !s || (s.from <= s.to && u.state.sliceDoc(s.from, s.to) === s.box.code)) return;
  queueMicrotask(() => {
    if (u.view.state.field(field, false)?.box !== s.box) return;
    s.box.close();
    toast("Those lines changed, so the edit was closed.");
  });
});

class BoxWidget extends WidgetType {
  constructor(readonly box: Box) {
    super();
  }
  eq(o: BoxWidget) {
    return o.box === this.box;
  }
  toDOM() {
    return this.box.el;
  }
  ignoreEvent() {
    return true;
  }
}

class NewLines extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(o: NewLines) {
    return o.text === this.text;
  }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = "edit-here-new";
    const { state } = view;
    const spans: [number, number, string][] = [];
    const parser = state.facet(language)?.parser;
    if (parser) highlightTree(parser.parse(this.text), { style: (tags) => highlightingFor(state, tags) }, (from, to, cls) => spans.push([from, to, cls]));
    let start = 0;
    for (const line of this.text.split("\n")) {
      const row = document.createElement("div");
      row.className = "cm-line";
      const end = start + line.length;
      let at = start;
      for (const [from, to, cls] of spans) {
        if (to <= at || from >= end) continue;
        if (from > at) row.append(this.text.slice(at, from));
        const span = document.createElement("span");
        span.className = cls;
        span.textContent = this.text.slice(Math.max(from, at), Math.min(to, end));
        row.append(span);
        at = Math.min(to, end);
      }
      row.append(this.text.slice(at, end) || (at === start ? "\u200b" : ""));
      el.append(row);
      start = end + 1;
    }
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

function button(label: string, run: () => void, primary = false): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = primary ? "primary" : "";
  b.textContent = label;
  b.onclick = run;
  return b;
}

const nameOfWho: Record<Who, string> = { claude: "Claude", local: "Local AI" };

class Box {
  readonly el = document.createElement("div");
  private readonly input = document.createElement("textarea");
  private readonly who = document.createElement("select");
  private readonly foot = document.createElement("div");
  private asked: Asked | null = null;
  private text: string | null = null;

  constructor(
    readonly view: EditorView,
    readonly path: string,
    readonly code: string,
  ) {
    this.el.className = "edit-here";
    this.el.setAttribute("role", "dialog");
    this.el.setAttribute("aria-label", "Edit with AI");
    this.input.rows = 1;
    this.input.placeholder = "What should change here?";
    this.input.oninput = () => this.grow();
    for (const w of available()) this.who.append(new Option(nameOfWho[w], w));
    const last = localStorage.getItem(LAST);
    if (available().includes(last as Who)) this.who.value = last!;
    this.who.setAttribute("aria-label", "Who to ask");
    this.who.onchange = () => localStorage.setItem(LAST, this.who.value);
    this.foot.className = "edit-here-foot";
    this.el.append(this.input, this.foot);
    this.el.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "Escape") this.close();
      else if (e.key === "Enter" && !e.shiftKey && e.target === this.input) void this.send();
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    this.idle();
  }

  focus() {
    this.input.focus();
  }

  private grow() {
    this.input.style.height = "auto";
    this.input.style.height = `${Math.min(this.input.scrollHeight, 160)}px`;
    this.view.requestMeasure();
  }

  private say(text: string, bad = false): HTMLElement {
    const s = document.createElement("span");
    s.className = `edit-here-says${bad ? " bad" : ""}`;
    s.setAttribute("role", "status");
    s.textContent = text;
    return s;
  }

  private idle(problem = "") {
    this.input.readOnly = false;
    this.foot.replaceChildren(this.who, this.say(problem, true), button("Cancel", () => this.close()), button("Ask", () => void this.send(), true));
    this.view.requestMeasure();
  }

  private put(changes: Change[] | null) {
    const s = this.view.state.field(field, false);
    if (s?.box === this) this.view.dispatch({ effects: show.of({ ...s, changes }) });
  }

  private async send() {
    const instruction = this.input.value.trim();
    if (!instruction || this.asked) return;
    const { state } = this.view;
    const at = state.field(field, false);
    if (at?.box !== this) return;
    this.put(null);
    const { doc } = state;
    const [first, last] = [doc.lineAt(at.from).number, doc.lineAt(at.to).number];
    const lines = (a: number, b: number) => (a > b ? "" : state.sliceDoc(doc.line(a).from, doc.line(b).to));
    const around = { before: lines(Math.max(1, first - AROUND), first - 1), after: lines(last + 1, Math.min(doc.lines, last + AROUND)) };
    const status = this.say("Working…");
    this.input.readOnly = true;
    this.foot.replaceChildren(status, button("Stop", () => (this.stop(), this.idle(), this.focus())));
    const request = { root: getState().root, path: this.path, fromLine: first, toLine: last, code: this.code, language: languageFor(this.path).id, instruction };
    const asked = (this.asked = askFor(this.who.value as Who, request, around, (s) => (status.textContent = s)));
    let answer: string;
    try {
      answer = await asked.answer;
    } catch (e) {
      if (this.asked !== asked) return;
      this.asked = null;
      return this.idle(e instanceof Error ? e.message : String(e));
    }
    if (this.asked !== asked) return;
    this.asked = null;
    const code = codeIn(answer);
    if (code === null) return this.idle(answer.trim() ? `No code in the answer: ${answer.trim().slice(0, 200)}` : "The answer was empty.");
    const text = sameIndent(this.code, code);
    const changes = changedLines(this.code, text);
    if (!changes.length) return this.idle("Nothing would change.");
    this.text = text;
    this.put(changes);
    const accept = button("Accept", () => this.accept(), true);
    this.input.readOnly = false;
    this.foot.replaceChildren(this.who, this.say("Enter in the box asks again."), button("Reject", () => this.close()), accept);
    // Only if you're still here, not typing somewhere else.
    if (this.el.contains(document.activeElement) || document.activeElement === document.body) accept.focus({ preventScroll: true });
  }

  private accept() {
    const s = this.view.state.field(field, false);
    if (s?.box !== this || this.text === null) return;
    let { from, to } = s;
    // No lines left: the line break goes too.
    if (!this.text && to < this.view.state.doc.length) to++;
    else if (!this.text && from > 0) from--;
    this.view.dispatch({ changes: { from, to, insert: this.text }, effects: show.of(null), userEvent: "input.ai", annotations: Transaction.addToHistory.of(true) });
    this.view.focus();
  }

  stop() {
    const asked = this.asked;
    this.asked = null;
    asked?.cancel();
  }

  close() {
    this.stop();
    if (this.view.state.field(field, false)?.box !== this) return;
    const focused = this.el.contains(document.activeElement);
    this.view.dispatch({ effects: show.of(null) });
    if (focused) this.view.focus();
  }
}

export function editHere(view: EditorView, path: string) {
  if (view.state.facet(EditorState.readOnly)) return toast("This file is read-only in Perihelion.");
  if (!available().length) return toast("Turn on the Claude or Local AI module first (Settings, Modules).");
  const { doc, selection } = view.state;
  const sel = selection.main;
  const from = doc.lineAt(sel.from).from;
  // A selection that ends at the start of a line doesn't include that line.
  const end = doc.lineAt(sel.to);
  const to = sel.to > sel.from && end.from === sel.to ? end.from - 1 : end.to;
  if (doc.lineAt(to).number - doc.lineAt(from).number >= MOST_LINES) return toast(`Pick at most ${MOST_LINES} lines.`);
  view.state.field(field, false)?.box.close();
  const box = new Box(view, path, view.state.sliceDoc(from, to));
  // The selection's color would hide the red and green.
  view.dispatch({ selection: { anchor: sel.from } });
  const effects: StateEffect<unknown>[] = [show.of({ box, from, to, changes: null })];
  if (view.state.field(field, false) === undefined) effects.unshift(StateEffect.appendConfig.of([field, stopWithEditor, watch]));
  view.dispatch({ effects });
  // show only counts once the field is there.
  if (!view.state.field(field, false)) view.dispatch({ effects: show.of({ box, from, to, changes: null }) });
  view.dispatch({ effects: EditorView.scrollIntoView(from, { y: "nearest", yMargin: 90 }) });
  requestAnimationFrame(() => box.focus());
}
