import { describe, expect, it } from "vitest";
import { CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { python } from "@codemirror/lang-python";
import { completionSources, tagSource, withoutDuplicates } from "./completion";

const labels = (r: CompletionResult | null) => r?.options.map((o) => o.label) ?? [];

async function query(withServer: boolean) {
  const server = tagSource(async (ctx: CompletionContext) => ({ from: ctx.pos - 4, options: [{ label: "ZeroDivisionError" }, { label: "zip" }] }), "lsp");
  const state = EditorState.create({
    doc: "Zero",
    extensions: [python(), ...(withServer ? [EditorState.languageData.of(() => [{ autocomplete: server }])] : [])],
  });
  const ctx = (s: (typeof completionSources)[number]) => s(new CompletionContext(state, 4, true));
  const [lsp, snippets, ...own] = completionSources.map(ctx);
  return { lsp: await lsp, snippets: await snippets, own: (await Promise.all(own)).flatMap(labels) };
}

describe("completion routing", () => {
  it("drops the grammar's copy of a name the language server offers", async () => {
    const { lsp, snippets, own } = await query(true);
    expect(labels(lsp as CompletionResult)).toContain("ZeroDivisionError");
    expect(snippets).toBeNull();
    expect(own).not.toContain("ZeroDivisionError");
    expect(own.length).toBeGreaterThan(10); // keywords and other builtins still there
  });
  it("leaves the grammar alone without a language server", async () => {
    const { lsp, own } = await query(false);
    expect(lsp).toBeNull();
    expect(own).toContain("ZeroDivisionError");
  });
  it("filters only what's taken", () => {
    const r = { from: 0, options: [{ label: "a" }, { label: "b" }] };
    expect(labels(withoutDuplicates(r, new Set(["b"])))).toEqual(["a"]);
    expect(withoutDuplicates(r, null)).toBe(r);
  });
});
