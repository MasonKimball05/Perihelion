// Routing completion sources, so the same name doesn't appear twice.
//
// CodeMirror shows every source's results side by side and never merges
// them. A Python file has the grammar's own sources (keywords, builtins,
// names in the file) and the language server's, so `ZeroDivisionError` came
// from both. Instead of letting CodeMirror find the sources itself, Perihelion
// hands it this fixed list of proxies (autocompletion's `override`):
//
//   proxy "lsp"        the language server's source (tagged by extension.ts)
//   proxy "snippets"   snippets (tagged by snippets/store.ts)
//   proxies 0..N       the language's own sources, in order, each dropping
//                      labels the language server already offered for this
//                      same keystroke
//
// Each proxy returns its source's result as is (its own range, filtering and
// validFor), so nothing else about completion changes. With no language
// server, the grammar's suggestions come through untouched.

import type { CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";
import type { EditorState } from "@codemirror/state";

type Tag = "lsp" | "snippets";
const TAG = Symbol("perihelionCompletionTag");
type Tagged = CompletionSource & { [TAG]?: Tag };

/** Marks one of Perihelion's own completion sources so the router can find it. */
export function tagSource<T extends CompletionSource>(source: T, tag: Tag): T {
  (source as Tagged)[TAG] = tag;
  return source;
}

const sourcesAt = (ctx: CompletionContext): Tagged[] =>
  ctx.state.languageDataAt<CompletionSource | readonly CompletionSource[]>("autocomplete", ctx.pos).flatMap((s) => (Array.isArray(s) ? s : [s])) as Tagged[];

const run = (source: CompletionSource | undefined, ctx: CompletionContext) =>
  source ? Promise.resolve(source(ctx)).catch(() => null) : Promise.resolve(null);

/** The language server's labels for one state and position, shared with the other proxies. */
const lspLabels = new WeakMap<EditorState, { pos: number; labels: Promise<Set<string> | null> }>();

function lspProxy(ctx: CompletionContext) {
  const result = run(
    sourcesAt(ctx).find((s) => s[TAG] === "lsp"),
    ctx,
  );
  lspLabels.set(ctx.state, { pos: ctx.pos, labels: result.then((r) => (r ? new Set(r.options.map((o) => o.label)) : null)) });
  return result;
}

const snippetProxy = (ctx: CompletionContext) =>
  run(
    sourcesAt(ctx).find((s) => s[TAG] === "snippets"),
    ctx,
  );

/** Drops options whose label the language server also offered. Exported for tests. */
export function withoutDuplicates(result: CompletionResult | null, taken: Set<string> | null): CompletionResult | null {
  if (!result || !taken?.size) return result;
  const options = result.options.filter((o) => !taken.has(o.label));
  return options.length === result.options.length ? result : { ...result, options };
}

const MAX_LANGUAGE_SOURCES = 6;

function languageProxy(index: number) {
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const own = sourcesAt(ctx).filter((s) => !s[TAG]);
    const result = await run(own[index], ctx);
    if (!result) return null;
    const shared = lspLabels.get(ctx.state);
    // Wait (briefly) for the server's answer to this same keystroke.
    const taken = shared && shared.pos === ctx.pos ? await Promise.race([shared.labels, new Promise<null>((r) => setTimeout(() => r(null), 1500))]) : null;
    return withoutDuplicates(result, taken);
  };
}

/** For autocompletion({ override }): the server first, then snippets, then the language's own. */
export const completionSources: CompletionSource[] = [lspProxy, snippetProxy, ...Array.from({ length: MAX_LANGUAGE_SOURCES }, (_, i) => languageProxy(i))];
