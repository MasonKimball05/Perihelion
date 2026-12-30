// Plugs a language server into one CodeMirror editor: document sync,
// completion, hover docs and go-to-definition. Diagnostics arrive as server
// notifications and are applied in manager.ts.

import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, hoverTooltip, keymap, ViewPlugin } from "@codemirror/view";
import { cardFooter, describeDeclaration, localSymbolAt, pickDeclaration, workspaceDeclarationQuery, worthShowing, type LocalSymbol } from "../editor/localHover";
import * as api from "../api";
import { snippet, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { lspManager } from "./manager";
import { convertSnippet, toLsp, uriToPath, type LspPosition } from "./positions";
import { openFile } from "../workspace";
import { getState, toast } from "../store";
import { renderMarkdown } from "./markdown";
import { lightbulb } from "./lightbulb";
import { peekExtension } from "./peek";
import { workspaceUndo } from "./apply";
import { occurrences } from "./occurrences";
import { inlayHints } from "./inlayHints";
import { semanticTokens } from "./semanticTokens";
import { tagSource } from "../editor/completion";

interface CompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string | { kind: string; value: string };
  sortText?: string;
  insertText?: string;
  insertTextFormat?: 1 | 2;
  textEdit?: { newText: string };
}

// LSP CompletionItemKind → the icon CodeMirror shows next to the suggestion.
const KIND: Record<number, string> = {
  2: "method", 3: "function", 4: "function", 5: "property", 6: "variable", 7: "class", 8: "interface",
  9: "namespace", 10: "property", 12: "constant", 13: "enum", 14: "keyword", 15: "text", 20: "enum",
  21: "constant", 22: "class", 25: "type",
};

function docText(d: CompletionItem["documentation"]): string | undefined {
  if (!d) return undefined;
  return typeof d === "string" ? d : d.value;
}

function completionSource(path: string, languageId: string) {
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const word = ctx.matchBefore(/[\w$]*/);
    const start = word ? word.from : ctx.pos;
    const prev = ctx.state.sliceDoc(start - 1, start);
    const triggerChar = prev === "." ? "." : undefined;
    if (!ctx.explicit && !triggerChar && (!word || word.from === word.to)) return null;
    if (!lspManager.configsFor(languageId).length) return null;
    // Every server that completes (basedpyright does, Ruff doesn't) contributes.
    let results: (CompletionItem[] | { items: CompletionItem[] })[];
    try {
      results = await lspManager.requestAll(path, "textDocument/completion", "completionProvider", {
        position: toLsp(ctx.state.doc, ctx.pos),
        context: triggerChar ? { triggerKind: 2, triggerCharacter: triggerChar } : { triggerKind: 1 },
      });
    } catch {
      return null;
    }
    if (!results.length || ctx.aborted) return null;
    const items = results.flatMap((r) => (Array.isArray(r) ? r : r.items ?? []));
    if (!items.length) return null;
    const sorted = [...items].sort((a, b) => (a.sortText ?? a.label).localeCompare(b.sortText ?? b.label));
    const options: Completion[] = sorted.map((item, i) => {
      const text = item.textEdit?.newText ?? item.insertText ?? item.label;
      const doc = docText(item.documentation);
      return {
        label: item.label,
        type: KIND[item.kind ?? 0],
        detail: item.detail,
        info: doc ? () => renderMarkdown(doc) : undefined,
        apply: item.insertTextFormat === 2 ? snippet(convertSnippet(text)) : text,
        // Keep the server's ranking: CodeMirror otherwise re-sorts by its own fuzzy score.
        boost: 99 - Math.round((198 * i) / Math.max(1, sorted.length)),
      };
    });
    return { from: word ? word.from : ctx.pos, options, validFor: /^[\w$]*$/ };
  };
}

type Hover = { contents: string | { value: string } | (string | { value: string })[] } | null;

function hoverSource(path: string, languageId: string) {
  return hoverTooltip(async (view, pos) => {
    // No server for this file (or none that hovers): guess from the text instead.
    if (!(await lspManager.canAnswer(path, "hoverProvider").catch(() => false))) {
      const sym = localSymbolAt(view.state, pos);
      if (!sym) return null;
      if (!sym.declaration) sym.declaration = await declarationElsewhere(path, sym.name);
      if (!worthShowing(sym)) return null;
      return { pos: sym.from, end: sym.to, above: true, create: () => ({ dom: localCard(sym, path, languageId) }) };
    }
    let res: Hover;
    try {
      res = await lspManager.requestFirst<Hover>(path, "textDocument/hover", "hoverProvider", { position: toLsp(view.state.doc, pos) });
    } catch {
      return null;
    }
    if (!res?.contents) return null;
    const parts = Array.isArray(res.contents) ? res.contents : [res.contents];
    const md = parts.map((p) => (typeof p === "string" ? p : p.value)).join("\n\n").trim();
    if (!md) return null;
    return {
      pos,
      above: true,
      create: () => ({ dom: renderMarkdown(md) }),
    };
  });
}

// ---------- the hover card for files without a server ----------

/** Project-search answers by name, for a while, so resting on a name twice doesn't search twice. */
const elsewhere = new Map<string, { at: number; result: Promise<LocalSymbol["declaration"]> }>();

/** Where another file in the project declares `name` (null if none does, or there's no project). */
function declarationElsewhere(path: string, name: string): Promise<LocalSymbol["declaration"]> {
  const root = getState().root?.replace(/\/+$/, "");
  const query = workspaceDeclarationQuery(name);
  if (!root || !query || !path.startsWith(root + "/")) return Promise.resolve(null);
  const key = `${root}\n${name}`;
  const cached = elsewhere.get(key);
  if (cached && Date.now() - cached.at < 30_000) return cached.result;
  const result = (async () => {
    const { hits } = await api.search(root, query, true, true);
    const hit = pickDeclaration(hits, path.slice(root.length + 1));
    if (!hit) return null;
    // Read that file for the doc comment and a signature that runs over lines.
    const lines = (await api.readFile(`${root}/${hit.path}`)).text.split("\n");
    const kind = "declaration" as const;
    return { ...describeDeclaration((n) => lines[n - 1] ?? "", lines.length, hit.line, name, kind), here: false, path: hit.path };
  })().catch(() => null);
  elsewhere.set(key, { at: Date.now(), result });
  return result;
}

/** The card: the declaration as code, its doc comment, then where it is (a link) and how often it's used. */
function localCard(sym: LocalSymbol, path: string, languageId: string): HTMLElement {
  const d = sym.declaration;
  const dom = d ? renderMarkdown(`\`\`\`${languageId}\n${d.code}\n\`\`\`${d.docs ? `\n\n${d.docs}` : ""}`) : document.createElement("div");
  dom.classList.add("lsp-doc");
  const foot = document.createElement("p");
  foot.className = "local-hover-foot";
  const f = cardFooter(sym);
  foot.append(f.prefix);
  if (f.link && d) {
    const root = getState().root?.replace(/\/+$/, "") ?? "";
    const a = document.createElement("a");
    a.href = "#";
    a.textContent = f.link;
    a.title = "Go to the declaration";
    a.onclick = (e) => {
      e.preventDefault();
      void openFile(d.path ? `${root}/${d.path}` : path, { line: d.line, col: d.col });
    };
    foot.append(a);
  }
  foot.append(f.suffix);
  dom.append(foot);
  return dom;
}

type Location = { uri: string; range: { start: LspPosition } };
type LocationLink = { targetUri: string; targetSelectionRange: { start: LspPosition } };

export async function goToDefinition(view: EditorView, path: string, pos = view.state.selection.main.head) {
  let res: Location | Location[] | LocationLink[] | null;
  try {
    res = await lspManager.requestFirst(path, "textDocument/definition", "definitionProvider", { position: toLsp(view.state.doc, pos) });
  } catch (e) {
    toast(String(e), "error");
    return true;
  }
  const first = Array.isArray(res) ? res[0] : res;
  if (!first) {
    toast("No definition found");
    return true;
  }
  const [uri, start] = "targetUri" in first ? [first.targetUri, first.targetSelectionRange.start] : [first.uri, first.range.start];
  await openFile(uriToPath(uri), { line: start.line + 1, col: start.character + 1 });
  return true;
}

/**
 * Always attached (even with no server for the language yet), so a server
 * installed later picks up files that are already open.
 */
export function lspExtension(path: string, languageId: string): Extension {
  // One source per editor: CodeMirror tracks sources by identity, so a new
  // function on every lookup would make it drop the answers it already has.
  const completions = tagSource(completionSource(path, languageId), "lsp");
  return [
    lightbulb(path),
    peekExtension(),
    workspaceUndo(path),
    occurrences(path),
    semanticTokens(path),
    inlayHints(path),
    ViewPlugin.define((view) => {
      lspManager.open(path, languageId, () => view.state.doc.toString());
      return {
        update(u) {
          if (u.docChanged) lspManager.change(path);
        },
        destroy() {
          lspManager.close(path);
        },
      };
    }),
    // Added *alongside* the language's own completions (keywords, snippets).
    EditorState.languageData.of(() => [{ autocomplete: completions }]),
    hoverSource(path, languageId),
    keymap.of([{ key: "F12", run: (view) => (goToDefinition(view, path), true) }]),
    // Cmd+click a name to jump to where it's defined.
    EditorView.domEventHandlers({
      mousedown(e, view) {
        if (!(e.metaKey || e.ctrlKey) || e.button !== 0) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos === null) return false;
        e.preventDefault();
        goToDefinition(view, path, pos);
        return true;
      },
    }),
  ];
}
