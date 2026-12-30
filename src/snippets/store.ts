// Where snippets come from, and how they reach the editor.
//
// Two sources, merged:
//   - extensions: snippet files installed from Open VSX (Extensions → Snippets),
//     handed over by src/modules/extensions/installed.ts
//   - yours: ~/.perihelion/snippets/<language>.json (one language) and
//     ~/.perihelion/snippets/*.code-snippets (each snippet's "scope" says where)
//
// Yours are re-read when you save one of them, and at most every few
// seconds otherwise, so editing them doesn't need a reload.

import { EditorState, type Extension } from "@codemirror/state";
import { snippet, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import * as api from "../api";
import { getState } from "../store";
import { tagSource } from "../editor/completion";
import { appliesTo, parseSnippetFile, snippetDetail, snippetVars, toTemplate, type Snippet } from "./snippets";

let fromExtensions: Snippet[] = [];
let fromUser: Snippet[] = [];
let userProblems: string[] = [];
let userLoadedAt = 0;
let userDir: string | null = null;

export async function snippetsDir(): Promise<string> {
  userDir ??= `${(await api.paths()).configDir}/snippets`;
  return userDir;
}

/** installed.ts: every installed extension's snippet files (path → text). */
export function setExtensionSnippets(list: { displayName: string; snippets?: { language?: string; path: string }[]; contents: Record<string, string> }[]) {
  const out: Snippet[] = [];
  for (const ext of list) {
    for (const entry of ext.snippets ?? []) {
      const text = ext.contents[entry.path];
      if (text === undefined) continue;
      try {
        out.push(...parseSnippetFile(text, { language: entry.language ?? null, source: ext.displayName }));
      } catch (e) {
        console.warn(`Snippets in ${ext.displayName} (${entry.path}): ${e}`);
      }
    }
  }
  fromExtensions = out;
}

let loading: Promise<void> | null = null;

/** Reads ~/.perihelion/snippets again (now, or only if it's been a while). */
export function loadUserSnippets(force = false): Promise<void> {
  // A read already under way is the one to wait for.
  if (loading) return loading;
  if (!force && Date.now() - userLoadedAt < 5000) return Promise.resolve();
  loading = readUserSnippets().finally(() => {
    userLoadedAt = Date.now();
    loading = null;
  });
  return loading;
}

async function readUserSnippets() {
  const dir = await snippetsDir();
  const entries = await api.listDir(dir).catch(() => []);
  const out: Snippet[] = [];
  const problems: string[] = [];
  for (const e of entries) {
    if (e.isDir) continue;
    const lang = e.name.endsWith(".json") ? e.name.slice(0, -5) : e.name.endsWith(".code-snippets") ? null : undefined;
    if (lang === undefined) continue;
    try {
      const text = (await api.readFile(`${dir}/${e.name}`)).text;
      out.push(...parseSnippetFile(text, { language: lang, source: e.name }));
    } catch (err) {
      problems.push(`${e.name}: ${err instanceof Error ? err.message : err}`);
    }
  }
  fromUser = out;
  userProblems = problems;
}

export const userSnippetProblems = () => userProblems;

/** Every snippet for a language: yours first (a prefix you define wins over an extension's). */
export function snippetsFor(languageId: string): Snippet[] {
  const mine = fromUser.filter((s) => appliesTo(s, languageId));
  const taken = new Set(mine.map((s) => s.prefix));
  return [...mine, ...fromExtensions.filter((s) => appliesTo(s, languageId) && !taken.has(s.prefix))];
}

/** Inserts a snippet at the selection (replacing `from`..`to`), filling in its variables. */
export function insertSnippet(view: EditorView, s: Snippet, path: string | null, from: number, to: number) {
  const sel = view.state.selection.main;
  const vars = snippetVars({
    path,
    root: getState().root,
    selection: view.state.sliceDoc(sel.from, sel.to),
    line: view.state.doc.lineAt(sel.head).text,
    lineComment: (view.state.languageDataAt<{ line?: string }>("commentTokens", sel.head)[0] ?? {}).line,
  });
  snippet(toTemplate(s.body, vars))(view, { label: s.prefix }, from, to);
}

function completionSource(path: string, languageId: string) {
  // Synchronous on purpose: the snippets are already in memory, and an
  // answer that arrives after the grammar's own (synchronous) completions
  // can be dropped. Your files are re-read in the background for next time.
  return (ctx: CompletionContext): CompletionResult | null => {
    const word = ctx.matchBefore(/[\w\-.#@!:]+$/);
    if (!word && !ctx.explicit) return null;
    // A prefix that's a dot or colon alone isn't a snippet request ("obj." completes members).
    if (word && !/[\w]/.test(word.text) && !ctx.explicit) return null;
    void loadUserSnippets();
    const list = snippetsFor(languageId);
    if (!list.length) return null;
    const from = word ? word.from : ctx.pos;
    const options: Completion[] = list.map((s) => ({
      label: s.prefix,
      detail: snippetDetail(s),
      info: () => {
        const el = document.createElement("pre");
        el.className = "snippet-preview";
        el.textContent = s.body;
        return el;
      },
      type: "snippet",
      boost: -1, // the language server's suggestions first, as in VS Code
      apply: (view, _c, f, t) => insertSnippet(view, s, path, f, t),
    }));
    return { from, options, validFor: /^[\w\-.#@!:]*$/ };
  };
}

/** Added to every file editor: snippets in completion. */
export function snippetExtension(path: string, languageId: string): Extension {
  // One source per editor: CodeMirror tracks sources by identity, so a new
  // function on every lookup would make it drop the answers it already has.
  const source = tagSource(completionSource(path, languageId), "snippets");
  return EditorState.languageData.of(() => [{ autocomplete: source }]);
}
