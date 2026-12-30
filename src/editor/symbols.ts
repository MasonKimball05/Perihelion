// The functions, classes and headings in a file, for Go to Symbol and the
// outline. A language server knows best (fromServer converts its answer);
// without one, the syntax tree does (fromTree), and for languages Perihelion only
// colours line by line (Swift, Ruby…) a scan for declarations (fromLines).
// All pure (symbols.test.ts); src/lsp/symbols.ts does the asking.

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { columnsOf } from "./indent";

export type SymbolKind = "class" | "function" | "method" | "variable" | "type" | "module" | "heading";

export interface CodeSymbol {
  name: string;
  kind: SymbolKind;
  /** The name's place, 1-based. */
  line: number;
  col: number;
  /** Everything it spans, 1-based lines. */
  from: number;
  to: number;
  children: CodeSymbol[];
}

// ---------- from a language server ----------

interface Range {
  start: { line: number; character: number };
  end: { line: number; character: number };
}
export interface DocumentSymbol {
  name: string;
  kind: number;
  range: Range;
  selectionRange: Range;
  children?: DocumentSymbol[];
}
/** The older, flat answer. */
export interface SymbolInformation {
  name: string;
  kind: number;
  location: { uri: string; range: Range };
  containerName?: string;
}

const KINDS: Record<number, SymbolKind> = {
  2: "module", 3: "module", 4: "module", 5: "class", 6: "method", 9: "method", 10: "type", 11: "type",
  12: "function", 23: "class", 26: "type",
};
export const kindOf = (lsp: number): SymbolKind => KINDS[lsp] ?? "variable";

export function fromServer(answer: DocumentSymbol[] | SymbolInformation[]): CodeSymbol[] {
  const tree = (s: DocumentSymbol): CodeSymbol => {
    const kind = kindOf(s.kind);
    return {
      name: s.name,
      kind,
      line: s.selectionRange.start.line + 1,
      col: s.selectionRange.start.character + 1,
      from: s.range.start.line + 1,
      to: s.range.end.line + 1,
      // A function's parameters and local variables would bury everything else.
      children: (s.children ?? []).filter((c) => !(kind === "function" || kind === "method") || kindOf(c.kind) !== "variable").map(tree),
    };
  };
  if (answer.length && "location" in answer[0]) {
    return nest(
      (answer as SymbolInformation[]).map(({ name, kind, location: { range } }) => ({
        name,
        kind: kindOf(kind),
        line: range.start.line + 1,
        col: range.start.character + 1,
        from: range.start.line + 1,
        to: range.end.line + 1,
        children: [],
      })),
    );
  }
  return inOrder((answer as DocumentSymbol[]).map(tree));
}

const inOrder = (list: CodeSymbol[]): CodeSymbol[] => [...list].sort((a, b) => a.line - b.line || a.col - b.col).map((s) => ({ ...s, children: inOrder(s.children) }));

/** Puts each symbol inside the closest one around it. */
export function nest(flat: CodeSymbol[]): CodeSymbol[] {
  const top: CodeSymbol[] = [];
  const open: CodeSymbol[] = [];
  for (const s of [...flat].sort((a, b) => a.from - b.from || b.to - a.to || a.col - b.col)) {
    while (open.length && !(open[open.length - 1].to >= s.to && open[open.length - 1].from < s.from)) open.pop();
    (open.length ? open[open.length - 1].children : top).push(s);
    open.push(s);
  }
  return top;
}

// ---------- from the syntax tree ----------

/** Syntax nodes that declare something, across CodeMirror's languages. */
const DECLARES = new Map<string, SymbolKind>(Object.entries({
  // JavaScript and TypeScript
  FunctionDeclaration: "function", ClassDeclaration: "class", MethodDeclaration: "method", PropertyDeclaration: "method", InterfaceDeclaration: "type",
  TypeAliasDeclaration: "type", EnumDeclaration: "type", NamespaceDeclaration: "module", VariableDeclaration: "variable",
  // Python (and C++, PHP, which use the same names)
  FunctionDefinition: "function", ClassDefinition: "class",
  // Rust
  FunctionItem: "function", StructItem: "class", EnumItem: "type", UnionItem: "class", TraitItem: "type", ImplItem: "class", ModItem: "module",
  ConstItem: "variable", StaticItem: "variable", TypeItem: "type", MacroDefinition: "function",
  // Go
  FunctionDecl: "function", MethodDecl: "method", TypeSpec: "type",
  // Java
  ConstructorDeclaration: "method",
  // C and C++
  ClassSpecifier: "class", StructSpecifier: "class", UnionSpecifier: "class", EnumSpecifier: "type", NamespaceDefinition: "module",
  // PHP
  TraitDeclaration: "class",
  // CSS
  RuleSet: "class", KeyframesStatement: "function",
}));
const NAMES = new Set([
  "VariableDefinition", "PropertyDefinition", "PrivatePropertyDefinition", "TypeDefinition", "VariableName", "BoundIdentifier", "TypeIdentifier",
  "DefName", "FieldName", "Definition", "Identifier", "FieldIdentifier", "ScopedIdentifier", "DestructorName", "OperatorName", "NamespaceIdentifier", "Name", "KeyframeName",
]);
/** What a C++ name can be wrapped in: `int *shop::total(int n)`. */
const WRAPS = new Set(["FunctionDeclarator", "PointerDeclarator", "ReferenceDeclarator"]);
const BODIES = new Set(["Block", "Body", "CompoundStatement"]);

function nameNode(node: SyntaxNode): SyntaxNode | null {
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (NAMES.has(c.name)) return c;
    if (WRAPS.has(c.name)) return nameNode(c);
    if (BODIES.has(c.name)) return null;
  }
  return null;
}

/** Whether a `const x = …` holds a function (or a class), which makes it worth listing anywhere. */
function holds(node: SyntaxNode): SymbolKind | null {
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.name === "ArrowFunction" || c.name === "FunctionExpression") return "function";
    if (c.name === "ClassExpression") return "class";
  }
  return null;
}

function fromTree(state: EditorState): CodeSymbol[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 300) ?? syntaxTree(state);
  const top: CodeSymbol[] = [];
  const open: { symbol: CodeSymbol; end: number }[] = [];
  const headings: { symbol: CodeSymbol; level: number }[] = [];
  const at = (pos: number) => {
    const line = state.doc.lineAt(pos);
    return { line: line.number, col: pos - line.from + 1 };
  };
  tree.iterate({
    enter(ref) {
      while (open.length && open[open.length - 1].end <= ref.from) open.pop();
      const inside = open[open.length - 1]?.symbol;
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(ref.name);
      if (heading) {
        const level = Number(heading[1]);
        const text = state.sliceDoc(ref.from, ref.to).split("\n")[0].replace(/^\s*#+\s*|\s+#+\s*$/g, "").trim();
        const place = at(ref.from);
        const symbol: CodeSymbol = { name: text || "(empty)", kind: "heading", ...place, from: place.line, to: state.doc.lines, children: [] };
        // A heading's section ends where the next one of its level (or above) starts.
        while (headings.length && headings[headings.length - 1].level >= level) headings.pop()!.symbol.to = place.line - 1;
        (headings[headings.length - 1]?.symbol.children ?? top).push(symbol);
        headings.push({ symbol, level });
        return false;
      }
      let kind = DECLARES.get(ref.name);
      if (!kind) return;
      const node = ref.node;
      let name: string;
      let pos: number;
      if (ref.name === "RuleSet") {
        const body = node.getChild("Block");
        name = state.sliceDoc(ref.from, body?.from ?? ref.to).replace(/\s+/g, " ").trim();
        pos = ref.from;
      } else if (ref.name === "ImplItem") {
        // "impl Drawable for Shop": the whole phrase is its name.
        const body = node.getChild("DeclarationList");
        name = state.sliceDoc(ref.from, body?.from ?? ref.to).replace(/\s+/g, " ").trim();
        pos = ref.from;
      } else {
        const found = nameNode(node);
        if (!found) return;
        name = state.sliceDoc(found.from, found.to);
        pos = found.from;
      }
      if (ref.name === "VariableDeclaration") {
        const held = holds(node);
        if (!held && inside && inside.kind !== "module") return;
        kind = held ?? "variable";
      }
      if (ref.name === "PropertyDeclaration" && !holds(node)) return; // only `go = () => …`
      if (kind === "function" && inside?.kind === "class" && ref.name !== "ArrowFunction") kind = "method";
      const symbol: CodeSymbol = { name, kind, ...at(pos), from: at(ref.from).line, to: at(ref.from + state.sliceDoc(ref.from, ref.to).trimEnd().length).line, children: [] };
      (inside?.children ?? top).push(symbol);
      open.push({ symbol, end: ref.to });
    },
  });
  return top;
}

// ---------- line by line ----------

const LINE =
  /^\s*(?:(?:public|private|protected|internal|fileprivate|open|final|static|override|abstract|sealed|data|async|export|mutating|nonisolated|local|inline|suspend|indirect|@\w+(?:\([^)]*\))?)\s+)*(class|struct|enum|protocol|extension|actor|interface|object|trait|module|namespace|func|fun|function|def|sub|init|defmodule|defp)\b\s*((?:[\w$]+(?:(?:\.|::)[\w$]+)*[?!]?)?)/;
const LINE_KINDS: Record<string, SymbolKind> = {
  class: "class", struct: "class", actor: "class", extension: "class", object: "class", enum: "type", protocol: "type", interface: "type", trait: "type",
  module: "module", namespace: "module", defmodule: "module",
};

function fromLines(state: EditorState): CodeSymbol[] {
  const { doc, tabSize } = state;
  const top: CodeSymbol[] = [];
  const open: { symbol: CodeSymbol; columns: number }[] = [];
  let last = 0; // the last line with anything on it
  for (let n = 1; n <= doc.lines; n++) {
    const { text } = doc.line(n);
    const columns = columnsOf(text, tabSize);
    if (columns < 0) continue;
    // Back out to something's own indent: it ended, on its closing line if it has one.
    while (open.length && open[open.length - 1].columns >= columns) {
      const closes = open[open.length - 1].columns === columns && /^\s*(\}|end\b|\))/.test(text);
      open.pop()!.symbol.to = closes ? n : last;
    }
    last = n;
    const m = LINE.exec(text);
    const name = m && (m[2] || (m[1] === "init" ? "init" : ""));
    if (!m || !name) continue;
    const inside = open[open.length - 1]?.symbol;
    const kind = LINE_KINDS[m[1]] ?? (inside && inside.kind !== "function" && inside.kind !== "module" ? "method" : "function");
    const symbol: CodeSymbol = { name: m[1] === "extension" ? `extension ${name}` : name, kind, line: n, col: m[0].length - name.length + 1, from: n, to: n, children: [] };
    (inside?.children ?? top).push(symbol);
    open.push({ symbol, columns });
  }
  for (const o of open) o.symbol.to = last;
  return top;
}

/** What the file's own text shows, with no server. */
export function symbolsInText(state: EditorState): CodeSymbol[] {
  const found = fromTree(state);
  return found.length ? found : fromLines(state);
}

// ---------- using them ----------

/** Every symbol top to bottom, with the names it's inside of. */
export function flatten(symbols: CodeSymbol[], inside: string[] = []): { symbol: CodeSymbol; inside: string[] }[] {
  return symbols.flatMap((symbol) => [{ symbol, inside }, ...flatten(symbol.children, [...inside, symbol.name])]);
}

/** The symbols around a line, outermost first, each with the ones beside it. */
export function trail(symbols: CodeSymbol[], line: number): { symbol: CodeSymbol; beside: CodeSymbol[] }[] {
  const symbol = symbols.find((s) => s.from <= line && line <= s.to);
  return symbol ? [{ symbol, beside: symbols }, ...trail(symbol.children, line)] : [];
}

/** The innermost symbol around a line. */
export function symbolAt(symbols: CodeSymbol[], line: number): CodeSymbol | null {
  const around = trail(symbols, line);
  return around.length ? around[around.length - 1].symbol : null;
}
