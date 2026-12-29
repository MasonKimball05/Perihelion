// Sticky scroll: the class, function or block that the top of the screen is
// inside of stays pinned there. It goes by indentation (indent.ts), so it
// needs no language server. Click a pinned line to go to it.

import { highlightingFor, syntaxTree } from "@codemirror/language";
import { EditorSelection, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { highlightTree, type Tag } from "@lezer/highlight";
import { closes, scopeLines } from "./indent";

const MOST = 5;
/** Where indentation doesn't mean "inside of". */
const PROSE = new Set(["plaintext", "markdown", "diff", "latex", "properties", "csv"]);

interface Shown {
  lines: number[];
  left: number;
  top: number;
  gutter: number;
  /** Where line numbers end, from the left. */
  numbers: number;
  height: number;
}

const plugin = ViewPlugin.fromClass(
  class {
    dom = document.createElement("div");
    rows = document.createElement("div");
    lines: number[] = [];
    /** Set by an edit or a parse: the same lines may read differently now. */
    stale = true;
    measure = { read: (v: EditorView) => this.read(v), write: (s: Shown, v: EditorView) => this.write(s, v) };

    constructor(readonly view: EditorView) {
      this.dom.className = "cm-sticky";
      this.dom.setAttribute("aria-hidden", "true"); // it repeats lines that are in the document
      this.dom.append(this.rows);
      this.dom.onmousedown = (e) => {
        const n = Number((e.target as HTMLElement).closest<HTMLElement>("[data-line]")?.dataset.line);
        e.preventDefault();
        if (n) this.go(n);
      };
      view.dom.append(this.dom);
      view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
      view.requestMeasure(this.measure);
    }
    onScroll = () => this.view.requestMeasure(this.measure);
    update(u: ViewUpdate) {
      const parsed = syntaxTree(u.state) !== syntaxTree(u.startState);
      if (u.docChanged || parsed) this.stale = true;
      if (this.stale || u.geometryChanged || u.viewportChanged) u.view.requestMeasure(this.measure);
    }
    destroy() {
      this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
      this.dom.remove();
    }

    scopesOf(n: number) {
      const { doc, tabSize } = this.view.state;
      // HTML's own comments mark a language where tags are the structure (JSX sits inside JavaScript).
      const comments = this.view.state.languageDataAt<{ block?: { open: string } }>("commentTokens", 0)[0];
      return scopeLines((i) => doc.line(i).text, doc.lines, n, tabSize, comments?.block?.open === "<!--").slice(0, MOST);
    }

    read(view: EditorView): Shown {
      const doc = view.state.doc;
      const box = view.scrollDOM.getBoundingClientRect();
      const height = view.defaultLineHeight;
      const lines: number[] = [];
      // Each pinned line hides one more, so look at the first line still showing below them.
      while (lines.length < MOST) {
        const y = box.top - view.documentTop + lines.length * height;
        if (y <= 0) break;
        const under = doc.lineAt(view.lineBlockAtHeight(y).from).number;
        const next = this.scopesOf(under)[lines.length];
        if (next === undefined || next >= under) break;
        // Its last line is about to go under it: let that show instead.
        if (closes((i) => doc.line(i).text, next, under, view.state.tabSize)) break;
        lines.push(next);
      }
      const gutters = view.scrollDOM.querySelector<HTMLElement>(".cm-gutters");
      const numbers = view.scrollDOM.querySelector(".cm-lineNumbers")?.getBoundingClientRect().right;
      return {
        lines,
        left: view.scrollDOM.scrollLeft,
        top: view.scrollDOM.offsetTop,
        gutter: gutters?.offsetWidth ?? 0,
        numbers: numbers === undefined ? 0 : numbers - box.left,
        height,
      };
    }

    write(s: Shown, view: EditorView) {
      if (this.stale || s.lines.join() !== this.lines.join()) {
        this.stale = false;
        this.lines = s.lines;
        this.rows.replaceChildren(...s.lines.map((n) => this.row(n)));
      }
      this.dom.style.display = s.lines.length ? "" : "none";
      this.dom.style.top = `${s.top}px`;
      this.dom.style.right = `${view.scrollDOM.offsetWidth - view.scrollDOM.clientWidth}px`;
      this.dom.style.setProperty("--sticky-gutter", `${s.gutter}px`);
      this.dom.style.setProperty("--sticky-numbers", `${s.numbers}px`);
      this.dom.style.setProperty("--sticky-left", `${-s.left}px`);
      this.dom.style.setProperty("--sticky-line", `${s.height}px`);
    }

    /** One pinned line: its number, and its text in the editor's colours. */
    row(n: number): HTMLElement {
      const { doc, tabSize } = this.view.state;
      const line = doc.line(n);
      const row = document.createElement("div");
      row.className = "cm-sticky-row";
      row.dataset.line = String(n);
      const number = document.createElement("span");
      number.className = "cm-sticky-number";
      number.textContent = this.view.dom.querySelector(".cm-lineNumbers") ? String(n) : "";
      const text = document.createElement("span");
      text.className = "cm-sticky-text";
      text.style.tabSize = String(tabSize);
      let pos = line.from;
      const add = (to: number, cls?: string) => {
        if (to <= pos) return;
        const span = document.createElement("span");
        if (cls) span.className = cls;
        span.textContent = doc.sliceString(pos, to);
        text.append(span);
        pos = to;
      };
      const colors = { style: (tags: readonly Tag[]) => highlightingFor(this.view.state, tags) };
      highlightTree(syntaxTree(this.view.state), colors, (from, to, cls) => (add(Math.max(from, line.from)), add(Math.min(to, line.to), cls)), line.from, line.to);
      add(line.to);
      row.append(number, text);
      return row;
    }

    go(n: number) {
      const line = this.view.state.doc.line(n);
      const at = line.from + /^\s*/.exec(line.text)![0].length;
      this.view.dispatch({ selection: EditorSelection.cursor(at), effects: EditorView.scrollIntoView(at, { y: "center" }) });
      this.view.focus();
    }

    /** Room to leave above the cursor, so it never ends up behind the pinned lines. */
    margin() {
      const { doc, selection } = this.view.state;
      const cursor = this.scopesOf(doc.lineAt(selection.main.head).number).length;
      return Math.max(this.lines.length, cursor) * this.view.defaultLineHeight;
    }
  },
  { provide: (p) => EditorView.scrollMargins.of((view) => ({ top: view.plugin(p)?.margin() ?? 0 })) },
);

const theme = EditorView.baseTheme({
  ".cm-sticky": {
    position: "absolute",
    left: 0,
    zIndex: 1, // over the text and gutters (one layer, at 0), under panels, tooltips and the palette
    overflow: "hidden",
    backgroundColor: "var(--bg)",
    fontFamily: "var(--editor-font)",
    lineHeight: "var(--sticky-line)",
    boxShadow: "0 1px 0 var(--hairline), 0 5px 8px -5px rgba(0, 0, 0, 0.35)",
    cursor: "pointer",
  },
  ".cm-sticky-row": { display: "flex", height: "var(--sticky-line)", whiteSpace: "pre" },
  ".cm-sticky-row:hover": { backgroundColor: "var(--hover)" },
  ".cm-sticky-number": {
    width: "var(--sticky-numbers)",
    marginRight: "calc(var(--sticky-gutter) - var(--sticky-numbers))",
    flexShrink: 0,
    boxSizing: "border-box",
    paddingRight: "6px", // as in the gutter (setup.ts)
    textAlign: "right",
    color: "color-mix(in srgb, var(--muted) 70%, transparent)",
    zIndex: 1,
  },
  ".cm-sticky-text": { paddingLeft: "6px", flex: 1, minWidth: 0, overflow: "hidden", textIndent: "var(--sticky-left)" },
});

export const stickyScroll: Extension = [plugin, theme];
export const canStick = (languageId: string) => !PROSE.has(languageId);
