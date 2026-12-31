// Emmet: "ul>li*3" and Tab in HTML and JSX, "m10" and Tab in CSS. The package
// is only loaded once a file that can use it is open.
//
// Tab also indents, so an abbreviation is only one where markup (or a CSS
// property) could start, and a word alone only when it's a tag. Where that is
// comes from the syntax tree, at the abbreviation's first letter.

import { hasNextSnippetField, snippet } from "@codemirror/autocomplete";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { Facet, Prec, type EditorState, type Extension } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import type * as Emmet from "emmet";

const HTML = new Set(["html", "vue", "svelte", "php"]);
const JSX = new Set(["javascriptreact", "typescriptreact"]);
const CSS_LIKE = new Set(["css", "scss", "sass", "less"]);

const TAGS = new Set(
  ("a abbr address article aside audio b blockquote body br button canvas caption cite code col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form " +
    "h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option output p picture pre progress q s samp " +
    "script search section select slot small source span strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track u ul var video").split(" "),
);

let emmet: typeof Emmet | null = null;
let loading: Promise<typeof Emmet> | null = null;
export const loadEmmet = () => (loading ??= import("emmet").then((m) => (emmet = m)));

type Syntax = "html" | "jsx" | "css" | "scss" | "sass" | "less";
const isStyle = (s: Syntax) => CSS_LIKE.has(s);

/** What the file's own language makes an abbreviation expand to; null where there are none. */
export function syntaxOf(languageId: string): Syntax | null {
  return HTML.has(languageId) ? "html" : JSX.has(languageId) ? "jsx" : CSS_LIKE.has(languageId) ? (languageId as Syntax) : null;
}

const NOT_MARKUP = /^(Comment|Script|OpenTag|CloseTag|SelfClosingTag|MismatchedCloseTag|DoctypeDecl|ProcessingInst)$/;
const NOT_JSX = /^(JSXEscape|JSXSpreadAttribute|JSXOpenTag|JSXCloseTag|JSXSelfClosingTag|JSXFragmentTag|LineComment|BlockComment|String|TemplateString)$/;
const NOT_STYLE = /^(Comment|LineComment|StringLiteral|Declaration|ParenthesizedContent|ArgList)$/;

function* up(node: SyntaxNode): Generator<SyntaxNode> {
  for (let n: SyntaxNode | null = node; n; n = n.parent) yield n;
}

/** Parsed as far as `pos`: right after typing on a busy computer, the editor may not have got there yet. */
const treeTo = (state: EditorState, pos: number) => ensureSyntaxTree(state, pos, 100) ?? syntaxTree(state);

/** Which syntax an abbreviation starting at `from` has, or null where it would be ordinary code or text. */
function syntaxAt(state: EditorState, from: number, own: Syntax): Syntax | null {
  const line = state.doc.lineAt(from);
  const before = state.sliceDoc(line.from, from);
  const nodes = [...up(treeTo(state, state.selection.main.head).resolveInner(from, 1))];
  const style = (s: Syntax) => (nodes.some((n) => n.name === "Block") && !nodes.some((n) => NOT_STYLE.test(n.name)) && /(^|[{;])\s*$/.test(before) ? s : null);
  if (isStyle(own)) return style(own);
  if (own === "html") {
    if (nodes.some((n) => n.name === "StyleSheet")) return style("css");
    if (nodes.some((n) => NOT_MARKUP.test(n.name)) || !nodes.some((n) => n.name === "Document")) return null;
    // {{ a.b }}, {% if a.b %} and Svelte's {a.b} are text to the HTML parser.
    return before.lastIndexOf("{") > before.lastIndexOf("}") ? null : "html";
  }
  for (const n of nodes) {
    if (NOT_JSX.test(n.name)) return null;
    if (n.name === "JSXElement") return "jsx";
    if (n.name !== "ParenthesizedExpression") continue;
    // The first thing in return ( … ), => ( … ), or on its own line in any other brackets.
    const first = !state.sliceDoc(n.from + 1, from).trim();
    return first && (!before.trim() || /^(ReturnStatement|ArrowFunction)$/.test(n.parent?.name ?? "")) ? "jsx" : null;
  }
  return null;
}

const cache = { html: {}, jsx: {}, css: {}, scss: {}, sass: {}, less: {} };
let names: Set<string> | null = null;
/** Emmet's own short names, such as "btn" and "input:text". */
const shortNames = (lib: typeof Emmet) => (names ??= new Set(Object.keys(lib.resolveConfig({ syntax: "html" }).snippets)));

/** Whether this is meant as markup, rather than a word or the end of a sentence. */
function isMarkup(lib: typeof Emmet, abbr: string, before: string, syntax: Syntax): boolean {
  if (/[.#>+^*(]$/.test(abbr)) return false;
  const alone = /^[\w:!-]+$/.test(abbr);
  if (alone && !/(^|[>}])\s*$/.test(before)) return false; // a word in a sentence
  if (abbr.startsWith("!")) return alone && !before.trim();
  const root = /^\(*([\w:$-]*)/.exec(abbr)![1];
  if (/^lorem(ru|sp)?\d*$/i.test(root)) return true;
  if (!root) return /^\(*[.#[]/.test(abbr) || abbr.startsWith("(");
  if (TAGS.has(root) || shortNames(lib).has(root)) return true;
  return !alone && (syntax === "jsx" ? /^[A-Z]/ : /^[a-z]\w*-/).test(root);
}

export interface Expansion {
  from: number;
  to: number;
  /** For CodeMirror's snippet(). */
  template: string;
}

const literal = (text: string) => text.replace(/[{}]/g, "\\$&");

/** The abbreviation that ends at the cursor and what it becomes, or null. */
export function abbreviationAt(state: EditorState, own: Syntax, lib: typeof Emmet): Expansion | null {
  const { main, ranges } = state.selection;
  if (ranges.length > 1 || !main.empty || state.readOnly) return null;
  const line = state.doc.lineAt(main.head);
  const col = main.head - line.from;
  const styled = isStyle(own) || treeTo(state, main.head).resolveInner(main.head, -1).name !== "Text";
  // In an HTML file both are possible until we know where it starts.
  for (const type of own === "html" ? (styled ? (["stylesheet", "markup"] as const) : (["markup"] as const)) : [isStyle(own) ? ("stylesheet" as const) : ("markup" as const)]) {
    const found = lib.extract(line.text, col, { type });
    if (!found?.abbreviation) continue;
    const from = line.from + found.start;
    const syntax = syntaxAt(state, from, own);
    if (!syntax || isStyle(syntax) !== (type === "stylesheet")) continue;
    if (type === "markup" && !isMarkup(lib, found.abbreviation, line.text.slice(0, found.start), syntax)) continue;
    try {
      const template = lib.default(found.abbreviation, {
        type,
        syntax,
        cache: cache[syntax],
        maxRepeat: 500,
        options: {
          "output.indent": "\t", // snippet() turns it into the file's own
          "output.field": (i, name) => `\${${i}${name ? `:${name.replace(/[{}]/g, "")}` : ""}}`,
          "output.text": literal,
          "output.selfClosingStyle": syntax === "jsx" ? "xhtml" : "html",
          "stylesheet.fuzzySearchMinScore": 0.3,
        },
      });
      // "foo" gives "foo: ;", which is only worth having for a real property.
      const nothing = type === "stylesheet" && /^([\w-]+): ?\$\{0\};?$/.exec(template);
      if (nothing && nothing[1] === found.abbreviation && !(typeof CSS !== "undefined" && CSS.supports(nothing[1], "initial"))) return null;
      return template ? { from, to: line.from + found.end, template } : null;
    } catch {
      return null; // not an abbreviation after all
    }
  }
  return null;
}

const ownSyntax = Facet.define<Syntax, Syntax | null>({ combine: (v) => v[0] ?? null });

function expand(view: EditorView, lib: typeof Emmet): boolean {
  const own = view.state.facet(ownSyntax);
  const found = own && abbreviationAt(view.state, own, lib);
  if (!found) return false;
  snippet(found.template)(view, null, found.from, found.to);
  return true;
}

/** Edit → Expand Abbreviation: the same without Tab. */
export function expandAbbreviation(view: EditorView): boolean {
  void loadEmmet().then((lib) => expand(view, lib), console.error);
  return true;
}

/** Added to every file editor; `isOn` says whether Tab expands (the "emmet" setting). */
export function emmetExtension(languageId: string, isOn: () => boolean): Extension {
  const syntax = syntaxOf(languageId);
  if (!syntax) return [];
  void loadEmmet().catch(console.error);
  // Before Tab indents, but after a suggestion's text and a snippet's next field.
  return [ownSyntax.of(syntax), Prec.high(keymap.of([{ key: "Tab", run: (view) => !!emmet && isOn() && !hasNextSnippetField(view.state) && expand(view, emmet) }]))];
}
