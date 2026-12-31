// Builds the set of CodeMirror extensions every editor gets.
//
// CodeMirror 6 is "nothing by default": line numbers, undo, bracket matching
// and autocomplete are each an extension you opt into. That's what makes it
// so customisable, and this file is where Perihelion makes its choices.
//
// Settings that can change while the editor is open (tab size, word wrap,
// line numbers, rulers) live in Compartments, which can be swapped out on a
// running editor with `reconfigure` instead of rebuilding it.

import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  ViewPlugin,
  Decoration,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { completionSources } from "./completion";
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { lintGutter, lintKeymap } from "@codemirror/lint";
import { tags as t } from "@lezer/highlight";
import type { Settings } from "../settings";
import { bracketColors } from "./bracketColors";
import { indentation, reindent } from "./fileIndent";
import { indentGuides } from "./indentGuides";
import { linkedTags } from "./linkedTags";
import { stickyScroll } from "./stickyScroll";
import { whitespace } from "./whitespace";

/** Syntax colours point at CSS variables, so themes swap without touching editors. */
export const perihelionHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.definitionKeyword, t.operatorKeyword], color: "var(--kw)" },
  { tag: [t.string, t.special(t.string), t.regexp, t.docString], color: "var(--str)" },
  { tag: [t.number, t.bool, t.null], color: "var(--num)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--comment)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: "var(--fn)" },
  { tag: [t.definition(t.function(t.variableName))], color: "var(--fn)" },
  { tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName)], color: "var(--type)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--prop)" },
  { tag: [t.variableName, t.definition(t.variableName), t.special(t.variableName)], color: "var(--variable)" },
  { tag: [t.operator, t.punctuation, t.separator], color: "var(--op)" },
  { tag: [t.constant(t.variableName), t.standard(t.variableName), t.self, t.atom], color: "var(--constant)" },
  { tag: [t.tagName, t.angleBracket], color: "var(--prop)" },
  { tag: t.heading, color: "var(--fn)", fontWeight: "bold" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "bold" },
  { tag: t.link, color: "var(--accent)", textDecoration: "underline" },
  { tag: t.meta, color: "var(--muted)" },
  { tag: t.invalid, color: "var(--error)" },
  // Diffs and patches: added and removed lines.
  { tag: t.inserted, color: "var(--added)" },
  { tag: t.deleted, color: "var(--error)" },
]);

const editorTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "var(--editor-size)", backgroundColor: "var(--bg)", color: "var(--text)" },
  ".cm-scroller": { fontFamily: "var(--editor-font)", lineHeight: "var(--line-height)" },
  ".cm-content": { caretColor: "var(--cursor)", padding: "10px 0 40vh" },
  ".cm-line": { padding: "0 16px 0 6px" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--cursor)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--selection) !important" },
  ".cm-activeLine": { backgroundColor: "var(--lineHighlight)" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "color-mix(in srgb, var(--muted) 70%, transparent)", border: "none", paddingLeft: "8px" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 6px 0 4px", minWidth: "3ch" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text)" },
  ".cm-foldGutter .cm-gutterElement": { color: "var(--muted)", opacity: "0.6" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--raised)", border: "none", color: "var(--muted)", borderRadius: "4px", padding: "0 6px" },
  ".cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--accent) 22%, transparent)", outline: "none", borderRadius: "2px" },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--selection) 60%, transparent)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--accent) 26%, transparent)", borderRadius: "2px" },
  ".cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--accent) 50%, transparent)" },
  ".cm-tooltip": { backgroundColor: "var(--raised)", border: "none", color: "var(--text)" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "color-mix(in srgb, var(--accent) 20%, transparent)", color: "var(--text)" },
  ".cm-panels": { backgroundColor: "var(--panel)", color: "var(--text)" },
  ".cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  ".cm-panel.cm-search": { padding: "8px 10px", fontFamily: "var(--ui-font)" },
  ".cm-panel.cm-search input, .cm-panel.cm-search button": { borderRadius: "5px", fontFamily: "inherit" },
  ".cm-textfield": { backgroundColor: "var(--bg)", border: "1px solid var(--border)", color: "var(--text)", padding: "3px 6px" },
  ".cm-button": { backgroundImage: "none", backgroundColor: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" },
  ".cm-ruler": { position: "absolute", top: 0, bottom: 0, borderLeft: "1px solid var(--border)", pointerEvents: "none" },
  ".cm-diagnostic": { fontFamily: "var(--ui-font)", padding: "6px 10px" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--error)", textUnderlineOffset: "3px", textDecorationSkipInk: "none" },
  ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "underline wavy var(--warning)", textUnderlineOffset: "3px", textDecorationSkipInk: "none" },
});

/** Vertical guide lines at the columns in settings.rulers (e.g. [80, 100]). */
function rulers(columns: number[]): Extension {
  if (!columns.length) return [];
  return ViewPlugin.fromClass(
    class {
      dom: HTMLElement;
      constructor(view: EditorView) {
        this.dom = document.createElement("div");
        this.dom.setAttribute("aria-hidden", "true");
        view.scrollDOM.querySelector(".cm-content")?.parentElement?.appendChild(this.dom);
        this.draw(view);
      }
      update(u: ViewUpdate) {
        if (u.geometryChanged) this.draw(u.view);
      }
      draw(view: EditorView) {
        const cw = view.defaultCharacterWidth;
        const left = view.contentDOM.offsetLeft + parseFloat(getComputedStyle(view.contentDOM).paddingLeft || "0");
        this.dom.innerHTML = columns.map((c) => `<div class="cm-ruler" style="left:${left + c * cw}px"></div>`).join("");
      }
      destroy() {
        this.dom.remove();
      }
    },
  );
}

/**
 * Highlights the lines with an empty cursor, like CodeMirror's
 * highlightActiveLine, but not lines inside a selection. drawSelection paints
 * the selection behind the text, so an opaque line highlight (most themes'
 * lineHighlight is a solid colour) would hide it. VS Code does the same.
 */
const activeLine = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet) this.decorations = this.build(u.view);
    }
    build(view: EditorView) {
      const mark = Decoration.line({ class: "cm-activeLine" });
      const starts = new Set<number>();
      for (const r of view.state.selection.ranges) if (r.empty) starts.add(view.state.doc.lineAt(r.head).from);
      return Decoration.set([...starts].sort((a, b) => a - b).map((from) => mark.range(from)));
    }
  },
  { decorations: (v) => v.decorations },
);

/** Makes trailing whitespace visible, faintly. */
const trailingSpace = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view);
    }
    build(view: EditorView) {
      const marks = [];
      const mark = Decoration.mark({ class: "cm-trailing-space" });
      for (const { from, to } of view.visibleRanges) {
        for (let pos = from; pos <= to; ) {
          const line = view.state.doc.lineAt(pos);
          const m = /[ \t]+$/.exec(line.text);
          // Skip the line the cursor is on, so typing a space isn't flagged instantly.
          if (m && !view.state.selection.ranges.some((r) => r.head >= line.from && r.head <= line.to)) {
            marks.push(mark.range(line.from + m.index, line.to));
          }
          pos = line.to + 1;
        }
      }
      return Decoration.set(marks);
    }
  },
  { decorations: (v) => v.decorations },
);

/**
 * A read-only viewer: Perihelion's colours, line numbers and syntax highlighting,
 * none of the editing machinery. Used by the diff view.
 */
export function viewerExtensions(s: Settings): Extension[] {
  return [
    settingsExtensions(s).gutter,
    EditorState.tabSize.of(s.tabSize),
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    syntaxHighlighting(perihelionHighlight),
    highlightSpecialChars(),
    drawSelection(),
    editorTheme,
  ];
}

export const compartments = {
  wrap: new Compartment(),
  gutter: new Compartment(),
  rulers: new Compartment(),
  guides: new Compartment(),
  /** Only in file tabs (FileEditor.tsx): a diff or a peek is too small for it. */
  sticky: new Compartment(),
  brackets: new Compartment(),
  whitespace: new Compartment(),
  tags: new Compartment(),
  readOnly: new Compartment(),
};

export function settingsExtensions(s: Settings) {
  return {
    wrap: s.wordWrap ? EditorView.lineWrapping : [],
    gutter: s.lineNumbers ? [lineNumbers(), highlightActiveLineGutter()] : [],
    rulers: rulers(s.rulers),
    guides: s.indentGuides ? indentGuides : [],
    sticky: s.stickyScroll ? stickyScroll : [],
    brackets: s.bracketColors ? bracketColors : [],
    whitespace: whitespace(s.showWhitespace),
    tags: s.linkedTags ? linkedTags : [],
  };
}

/** Re-applies settings to every open editor after settings.json changes. */
export function reconfigureAll(views: Iterable<EditorView>, s: Settings) {
  const ext = settingsExtensions(s);
  for (const v of views) {
    v.dispatch({
      effects: [
        reindent(v.state, s),
        compartments.wrap.reconfigure(ext.wrap),
        compartments.gutter.reconfigure(ext.gutter),
        compartments.rulers.reconfigure(ext.rulers),
        compartments.guides.reconfigure(ext.guides),
        compartments.sticky.reconfigure(ext.sticky),
        compartments.brackets.reconfigure(ext.brackets),
        compartments.whitespace.reconfigure(ext.whitespace),
        compartments.tags.reconfigure(ext.tags),
      ],
    });
  }
}

export function baseExtensions(s: Settings, readOnly: boolean): Extension[] {
  const ext = settingsExtensions(s);
  return [
    compartments.gutter.of(ext.gutter),
    indentation(s),
    compartments.wrap.of(ext.wrap),
    compartments.rulers.of(ext.rulers),
    compartments.guides.of(ext.guides),
    compartments.brackets.of(ext.brackets),
    compartments.whitespace.of(ext.whitespace),
    compartments.tags.of(ext.tags),
    compartments.readOnly.of(EditorState.readOnly.of(readOnly)),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    lintGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    syntaxHighlighting(perihelionHighlight),
    bracketMatching(),
    closeBrackets(),
    // Sources go through a router so a name isn't listed twice (completion.ts).
    autocompletion({ activateOnTyping: true, maxRenderedOptions: 80, override: completionSources }),
    rectangularSelection(),
    crosshairCursor(),
    activeLine,
    highlightSelectionMatches(),
    trailingSpace,
    editorTheme,
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      ...lintKeymap,
      indentWithTab,
    ]),
  ];
}
