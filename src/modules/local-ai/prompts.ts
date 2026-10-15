// What the editor actions ask the local model. Unlike Claude Code, a local
// model doesn't understand `@file#L3-7` references, so the code goes inline
// (it can still read the rest of the file with its read_file tool).
// Pure functions: tested in local-ai.test.ts.

import { displayPath, fence, lineLabel, type CodeContext } from "../claude/prompts";

export type LocalPromptKind = "ask" | "explain" | "fix" | "tests";

const MAX_INLINE = 12_000;

function where(ctx: CodeContext) {
  return `${displayPath(ctx.root, ctx.path)} (${lineLabel(ctx.fromLine, ctx.toLine)})`;
}

function code(ctx: CodeContext) {
  if (!ctx.text.trim()) return "";
  const lang = !ctx.language || ctx.language === "plaintext" ? "" : ctx.language.replace(/^typescriptreact$/, "tsx").replace(/^javascriptreact$/, "jsx");
  if (ctx.text.length > MAX_INLINE) return `\n\n(The selection is long; read ${lineLabel(ctx.fromLine, ctx.toLine)} of the file with read_file.)`;
  return "\n\n" + fence(ctx.text, lang);
}

export function localPrompt(kind: LocalPromptKind, ctx: CodeContext): string {
  switch (kind) {
    case "ask":
      // Left in the input box for you to finish.
      return `About this code from ${where(ctx)}:${code(ctx)}\n\n`;
    case "explain":
      return `Explain what this code from ${where(ctx)} does and how it fits into the rest of the file.${code(ctx)}`;
    case "tests":
      return `Write tests for this code from ${where(ctx)}. Look at how the project already tests things and follow that.${code(ctx)}`;
    case "fix": {
      const probs = (ctx.diagnostics ?? []).map((d) => `- ${d.severity} at line ${d.line}:${d.col}${d.source ? ` (${d.source})` : ""}: ${d.message.trim()}`);
      const what = probs.length
        ? `Fix ${probs.length === 1 ? "this problem" : "these problems"} in ${where(ctx)}:\n${probs.join("\n")}`
        : `Find and fix the problem in ${where(ctx)}.`;
      return what + code(ctx);
    }
  }
}
