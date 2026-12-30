// Prompts the editor sends to Claude Code. Pure functions (no DOM, no store),
// so they're unit-tested in claude.test.ts.
//
// Claude Code reads `@path` as "this file", and `@path#L10-20` as those
// lines of it. We pass references rather than pasting whole files: Claude
// reads the file itself, sees the surrounding code, and the prompt stays
// short. A small selection is also quoted inline, so Claude sees exactly what
// you highlighted even if the file has unsaved changes.

export interface CodeContext {
  /** Workspace folder; paths inside it are written relative to it. */
  root: string | null;
  /** Absolute path of the file. */
  path: string;
  /** 1-based, inclusive. */
  fromLine: number;
  toLine: number;
  /** The selected text, or the whole current line when nothing is selected. */
  text: string;
  /** Language id for the code fence ("typescript", "python"). */
  language?: string;
  /** Problems on those lines, for "Fix this problem". */
  diagnostics?: { line: number; col: number; severity: string; message: string; source?: string }[];
}

export type PromptKind = "ask" | "explain" | "fix" | "tests";

/** Quote code inline only up to this size; past it the @reference is enough. */
const INLINE_MAX_LINES = 60;
const INLINE_MAX_CHARS = 4000;

/** The path as Claude Code should see it: relative inside the workspace, absolute outside. */
export function displayPath(root: string | null, path: string): string {
  const r = root?.replace(/\/+$/, "");
  return r && path.startsWith(r + "/") ? path.slice(r.length + 1) : path;
}

/**
 * An @-mention for a file. Paths with spaces or quotes are wrapped in double
 * quotes (Claude Code's syntax for them), with `"` and `\` escaped.
 */
export function fileRef(root: string | null, path: string): string {
  const p = displayPath(root, path);
  return /^[\w@%+=:,./~-]+$/.test(p) ? `@${p}` : `@"${p.replace(/["\\]/g, (c) => "\\" + c)}"`;
}

export const lineLabel = (from: number, to: number) => (from === to ? `line ${from}` : `lines ${from}-${to}`);

/** `@src/a.ts#L3-7`: a file and line range, the form Claude Code's IDE integrations insert. */
export function rangeRef(ctx: Pick<CodeContext, "root" | "path" | "fromLine" | "toLine">): string {
  const lines = ctx.fromLine === ctx.toLine ? `L${ctx.fromLine}` : `L${ctx.fromLine}-${ctx.toLine}`;
  return `${fileRef(ctx.root, ctx.path)}#${lines}`;
}

/** A Markdown code fence long enough that backticks inside the code can't close it. */
export function fence(code: string, language = ""): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((m) => m.length));
  const ticks = "`".repeat(Math.max(3, longest + 1));
  return `${ticks}${language}\n${code.replace(/\n$/, "")}\n${ticks}`;
}

function quoted(ctx: CodeContext): string {
  const lines = ctx.text.split("\n").length;
  if (!ctx.text.trim() || lines > INLINE_MAX_LINES || ctx.text.length > INLINE_MAX_CHARS) return "";
  return "\n" + fence(ctx.text, fenceLang(ctx.language));
}

/** CodeMirror language ids that aren't also common fence names. */
function fenceLang(id?: string): string {
  if (!id || id === "plaintext") return "";
  return ({ javascriptreact: "jsx", typescriptreact: "tsx" } as Record<string, string>)[id] ?? id;
}

/** The prompt each editor action types into the Claude session. */
export function buildPrompt(kind: PromptKind, ctx: CodeContext): string {
  const ref = rangeRef(ctx);
  const where = `${ref} (${lineLabel(ctx.fromLine, ctx.toLine)})`;
  switch (kind) {
    case "ask":
      // Left unsent, with a blank line for your question.
      return `About ${where}:${quoted(ctx)}\n\n`;
    case "explain":
      return `Explain what this code in ${where} does and how it fits into the rest of the file.${quoted(ctx)}`;
    case "tests":
      return (
        `Write tests for the code in ${where}. Use the project's existing test framework and conventions, ` +
        `put them where the project keeps its tests, and run them.${quoted(ctx)}`
      );
    case "fix": {
      const probs = (ctx.diagnostics ?? []).map(
        (d) => `- ${d.severity} at line ${d.line}:${d.col}${d.source ? ` (${d.source})` : ""}: ${d.message.trim()}`,
      );
      const what = probs.length ? `Fix ${probs.length === 1 ? "this problem" : "these problems"} in ${where}:\n${probs.join("\n")}` : `Find and fix the problem in ${where}.`;
      return what + quoted(ctx);
    }
  }
}

/** The one-shot prompt for the quick Explain popover (`claude -p`, read-only). */
export function quickExplainPrompt(ctx: CodeContext): string {
  return (
    `Briefly explain what this code from ${rangeRef(ctx)} (${lineLabel(ctx.fromLine, ctx.toLine)}) does. ` +
    `Answer in at most 150 words of Markdown, no preamble. Read the file only if the snippet alone isn't enough.` +
    (quoted(ctx) || `\n(The selection is large: read those lines from the file.)`)
  );
}

/**
 * Makes text safe to type into the terminal: drops control characters (an
 * ESC in the selection could end the paste early and run as keystrokes),
 * keeping newlines and tabs, and normalizes CRLF.
 */
export function sanitizeForPty(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

/**
 * Wraps text in bracketed-paste markers, so Claude Code takes it as one
 * pasted block: newlines stay newlines instead of each pressing Enter.
 */
export function bracketedPaste(text: string): string {
  return `\x1b[200~${sanitizeForPty(text)}\x1b[201~`;
}

/** Quotes a word for the shell (the claude command path, if it has spaces). */
export function shellQuote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** What the panel types into its shell to start Claude Code. `exec` so quitting Claude ends the tab. */
export function launchCommand(command: string, resume: boolean, windows = false, ide = false): string {
  // --ide: connect to Perihelion (the port is in CLAUDE_CODE_SSE_PORT; claude_ide.rs).
  const flags = `${resume ? " --continue" : ""}${ide ? " --ide" : ""}`;
  // PowerShell has no `exec`; `claude; exit` ends the tab when Claude quits, the same way.
  if (windows) return `& '${(command || "claude").replace(/'/g, "''")}'${flags}; exit`;
  return `exec ${shellQuote(command || "claude")}${flags}`;
}
