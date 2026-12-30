// The tools a local model may call, and the pure helpers behind them.
// No DOM, no store, no Tauri: tested in local-ai.test.ts.
//
// The model only ever names files relative to the open folder. resolvePath()
// turns that into a real path and refuses anything that would leave the
// folder (absolute paths, "..", drive letters), so a confused or hostile
// answer can't read or write outside your project.
//
// That check is on the text of the path; agent.ts also checks where the path
// really leads (insideRoot, with symlinks resolved), because a symlink in a
// project could point anywhere.
//
// Reading is free; writing (write_file, edit_file) always goes through an
// approval step in the UI first (see agent.ts), and writeRule() decides which
// files a model may never write (.git) or must always ask about.

import { isProjectFolder } from "../../oldName";

/** Ollama's tool format (the same shape OpenAI uses). */
export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: { type: "object"; properties: Record<string, unknown>; required: string[] } };
}

const str = (description: string) => ({ type: "string", description });
const int = (description: string) => ({ type: "integer", description });

export const TOOLS: ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List files in the project (paths relative to the project folder). Optionally filter by a substring or glob such as *.py.",
      parameters: { type: "object", properties: { filter: str("Optional substring or glob, e.g. 'src/' or '*.lisp'") }, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a text file from the project, with line numbers. Read a file before editing it.",
      parameters: {
        type: "object",
        properties: {
          path: str("Path relative to the project folder"),
          start_line: int("Optional first line to read (1-based)"),
          end_line: int("Optional last line to read (inclusive)"),
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search",
      description: "Search the text of every file in the project. Returns matching lines as path:line: text.",
      parameters: {
        type: "object",
        properties: { query: str("Text to look for"), regex: { type: "boolean", description: "Treat query as a regular expression" } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create a new file, or replace a whole file, with the given content. The user approves each write. Prefer edit_file for small changes to existing files.",
      parameters: { type: "object", properties: { path: str("Path relative to the project folder"), content: str("The complete new file content") }, required: ["path", "content"] },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description:
        "Replace one exact piece of text in an existing file. old_text must match the file exactly (including indentation) and appear only once; include a few surrounding lines to make it unique. The user approves each edit.",
      parameters: {
        type: "object",
        properties: { path: str("Path relative to the project folder"), old_text: str("Exact text to replace"), new_text: str("Text to put in its place") },
        required: ["path", "old_text", "new_text"],
      },
    },
  },
];

/**
 * Offered only when Perihelion knows the project's test command (check.ts,
 * chooseTests). Runs nothing the model chooses: the command is the project's,
 * and the user approves it once per conversation.
 */
export const RUN_TESTS_TOOL: ToolSpec = {
  type: "function",
  function: {
    name: "run_tests",
    description:
      "Run the project's tests (its usual test command; the user approves it first) and get the result. Use it after changing behaviour, to see if anything broke. Give a target to run only the tests that matter: the whole suite of a big project can take many minutes.",
    parameters: {
      type: "object",
      properties: {
        target: str("Optional: which tests, added to the test command, e.g. a test file (tests/test_dates.py, src/a.test.ts) or a module (src.tests.users.test_house_utils). Leave it out to run everything."),
      },
      required: [],
    },
  },
};

/** Offered when search by meaning is on (semantic.ts). */
export const SEARCH_CODE_TOOL: ToolSpec = {
  type: "function",
  function: {
    name: "search_code",
    description:
      "Find code by what it does, in plain words (\"where is the tax added\", \"how are users logged in\"), when you don't know the names to search for. Returns the closest pieces of code with their file and lines. For exact names or strings, use search instead.",
    parameters: { type: "object", properties: { query: { type: "string", description: "What the code does, in a few words." } }, required: ["query"] },
  },
};

export const WRITE_TOOLS = new Set(["write_file", "edit_file"]);

const COMMAND = /^\s*(npx|npm|yarn|pnpm|node|deno|bun|python3?|pip3?|pytest|cargo|rustc|go|tsc|ruff|mypy|make|bash|sh|zsh|pwsh|dotnet|mvn|gradle)\b/;
const SCRIPT_EXT = /\.(sh|bash|zsh|fish|ps1|bat|cmd)$|(^|\/)makefile$/i;
// A new "try it" script (debug-slugify.js, test-x.mjs, verify.py) that only
// prints things: the model writing code to run, which it can't. Real tests
// (they use a test framework) and other new files are fine.
const SCRATCH_NAME = /(^|\/)(debug|tmp|temp|scratch|try|verify|check|run|quick|final|test)([-_.][^/]*)?\.(m?js|cjs|ts|py)$/i;
const PRINTS = /console\.log\(|\bprint\(/;
const TEST_FRAMEWORK = /\b(describe|it|test)\(|node:test|vitest|jest|unittest|pytest|\bassert\b/;

/**
 * A write that's really an attempt to run something: a short file holding
 * just a command (`tmp_check.ts` containing `npx tsc --noEmit`), which the
 * local model sometimes writes thinking it will run. Or an empty write meant
 * to delete a file. Returns why it's refused, or null.
 */
export function runAttempt(rel: string, content: string, exists: boolean): string | null {
  const lines = content.trim().split("\n").filter((l) => l.trim());
  if (!content.trim() && exists) {
    return "writing a file empty doesn't delete it, and you can't delete files. Nothing was changed; tell the user which file to delete";
  }
  if (lines.length > 0 && lines.length <= 2 && lines.every((l) => COMMAND.test(l)) && !SCRIPT_EXT.test(rel)) {
    return `writing a file doesn't run it, and you can't run commands (Perihelion runs the project's check itself when you finish). Nothing was written to ${rel}. Don't create files to try things; carry on, or finish and say what to run`;
  }
  if (!exists && SCRATCH_NAME.test(rel) && PRINTS.test(content) && !TEST_FRAMEWORK.test(content)) {
    return `${rel} looks like a script to try something out, and you can't run it (writing a file never runs it, and you can't delete it afterwards). Nothing was written. Read the code to work out what it does instead`;
  }
  return null;
}

/**
 * A model-supplied relative path → an absolute path inside `root`, or an
 * error. Separators may be / or \ (Windows); the result uses the root's own
 * style for the join.
 */
export function resolvePath(root: string, rel: unknown): { ok: true; path: string; rel: string } | { ok: false; error: string } {
  if (typeof rel !== "string" || !rel.trim()) return { ok: false, error: "path is required" };
  let p = rel.trim().replace(/\\/g, "/");
  const r = root.replace(/\\/g, "/").replace(/\/+$/, "");
  // Accept an absolute path only when it's inside the folder (models sometimes echo the full path).
  if (p.startsWith(r + "/")) p = p.slice(r.length + 1);
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p) || p.startsWith("~")) return { ok: false, error: `${rel} is outside the project; use a path relative to the project folder` };
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return { ok: false, error: `${rel} goes outside the project ("..")` };
    parts.push(seg);
  }
  if (!parts.length) return { ok: false, error: "path is required" };
  const relClean = parts.join("/");
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  const base = root.replace(/[\\/]+$/, "");
  return { ok: true, path: base + sep + parts.join(sep), rel: relClean };
}

/**
 * Is `real` (a path with symlinks resolved) inside `root` (likewise)?
 * Case-insensitive when `caseless`: Windows and macOS' default disks.
 */
export function insideRoot(root: string, real: string, caseless = true): boolean {
  const norm = (p: string) => {
    const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
    return caseless ? s.toLowerCase() : s;
  };
  const r = norm(root);
  const p = norm(real);
  return p === r || p.startsWith(r + "/");
}

/**
 * What a model may do to a file (by its path relative to the project):
 *   "blocked"  never: anything under .git (hooks there run on your next commit)
 *   "ask"      always ask, even with auto-approve: files that make Perihelion, an
 *              editor or CI run commands (.perihelion/run.json, .vscode, .github)
 *   "ok"       the usual rules
 */
/**
 * When a change goes ahead without being shown to you first (settings.json →
 * localAi.approve / askFor / skipFor):
 *
 *   approve  "ask"    every change waits for Apply           (the default)
 *            "edits"  changes to existing files apply; new files wait
 *            "all"    everything applies
 *   askFor   patterns that always wait, whatever `approve` says
 *   skipFor  patterns that never wait (unless askFor also matches)
 *
 * Folders that can run things (.github, .vscode, .perihelion, .idea), the model's own
 * instructions (AGENTS.md, QWEN.md, CLAUDE.md at the top) and the files that
 * decide what the check after changes runs (package.json, tsconfig*.json,
 * Cargo.toml, build.rs, go.mod, pyproject.toml, setup.py, Makefile…) always wait,
 * and .git is never written. Patterns: "*.md", "docs/**", "src/gen/", "package.json"
 * (one without a "/" matches the file name in any folder).
 */
export type ApproveMode = "ask" | "edits" | "all";
export interface ApprovalRules {
  approve: ApproveMode;
  askFor: string;
  skipFor: string;
}

export function skipsApproval(rel: string, isNew: boolean, rules: ApprovalRules, allowRest = false): boolean {
  if (writeRule(rel) !== "ok") return false;
  if (matchesAny(rel, rules.askFor)) return false;
  if (allowRest || matchesAny(rel, rules.skipFor)) return true;
  return rules.approve === "all" || (rules.approve === "edits" && !isNew);
}

/** "*.md, docs/**" (commas, spaces or new lines between patterns). */
export function matchesAny(rel: string, patterns: string | undefined): boolean {
  return (patterns ?? "").split(/[\s,]+/).some((p) => p && globMatch(rel, p));
}

export function globMatch(rel: string, pattern: string): boolean {
  let p = pattern.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
  if (!p) return false;
  if (p.endsWith("/")) p += "**";
  const re = p
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) => (part === "**/" ? "(?:.*/)?" : part === "**" ? ".*" : part === "*" ? "[^/]*" : part === "?" ? "[^/]" : part.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
    .join("");
  const path = rel.replace(/\\/g, "/");
  // No "/" in the pattern: it's about the file name, in any folder.
  return new RegExp(`^${re}$`, "i").test(p.includes("/") ? path : path.slice(path.lastIndexOf("/") + 1));
}

const BUILD_FILES = new Set(["package.json", "cargo.toml", "build.rs", "go.mod", "pyproject.toml", "setup.py", "setup.cfg", "ruff.toml", ".ruff.toml", "makefile"]);

export function writeRule(rel: string): "blocked" | "ask" | "ok" {
  const parts = rel.toLowerCase().split("/");
  if (parts.includes(".git")) return "blocked";
  if (isProjectFolder(parts[0]) || parts[0] === ".vscode" || parts[0] === ".github" || parts[0] === ".idea") return "ask";
  // The instructions the model itself follows (agent.ts, projectRules): never changed without you seeing it.
  if (parts.length === 1 && (parts[0] === "agents.md" || parts[0] === "qwen.md" || parts[0] === "claude.md")) return "ask";
  // Files that decide what the check after changes (check.ts) runs: a change
  // to them could make Perihelion run something else, so you always see it first.
  const name = parts[parts.length - 1];
  if (BUILD_FILES.has(name) || /^tsconfig.*\.json$/.test(name) || parts[0] === ".cargo") return "ask";
  return "ok";
}

/** Ollama sends arguments as an object; some models send a JSON string. */
/** A run_tests target: test files or module names, space-separated, nothing a shell would act on. */
export function testTarget(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return "";
  const t = v.trim();
  return t.length <= 300 && /^[A-Za-z0-9_.\/:-]+( [A-Za-z0-9_.\/:-]+)*$/.test(t) && !t.split(" ").some((p) => p.startsWith("-") || p.split(/[\/]/).includes("..")) ? t : null;
}

export function parseArgs(args: unknown): Record<string, unknown> {
  let v: unknown = args;
  if (typeof args === "string") {
    try {
      v = JSON.parse(args);
    } catch {
      return {};
    }
  }
  return v && typeof v === "object" && !Array.isArray(v) ? withAliases(v as Record<string, unknown>) : {};
}

// Names models use for our parameters (qwen3-coder sometimes writes Claude's
// file_path / old_string / new_string): with them, a call silently lost its
// path, failed, and the model decided it "can't read files".
const ALIASES: Record<string, string[]> = {
  path: ["file_path", "filepath", "file", "filename", "file_name"],
  old_text: ["old_string", "old_str", "search"],
  new_text: ["new_string", "new_str", "replacement", "replace"],
  content: ["contents", "file_content", "new_content"],
  query: ["pattern", "q"],
};

function withAliases(a: Record<string, unknown>): Record<string, unknown> {
  const out = { ...a };
  for (const [name, others] of Object.entries(ALIASES)) {
    if (out[name] !== undefined) continue;
    const alt = others.find((o) => out[o] !== undefined);
    if (alt) out[name] = out[alt];
  }
  return out;
}

/** File text with line numbers, as read_file returns it, limited to `max` lines. */
export function numberLines(text: string, start = 1, end?: number, max = 800): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const from = Math.max(1, Math.floor(start) || 1);
  const to = Math.min(lines.length, end ? Math.floor(end) : lines.length, from + max - 1);
  const width = String(to).length;
  const body = lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(width)}| ${l}`);
  let note = "";
  // Say there's more only when we stopped early, not when the caller asked for a range.
  const wanted = Math.min(lines.length, end ? Math.floor(end) : lines.length);
  if (to < wanted) note = `\n… (${lines.length} lines in all; ask for start_line=${to + 1} to read more)`;
  if (!lines.length || (lines.length === 1 && lines[0] === "")) return "(empty file)";
  return body.join("\n") + note;
}

/** A glob like *.py or src/**\/*.ts → a test; anything else is a substring match. */
export function fileFilter(filter: unknown): (path: string) => boolean {
  if (typeof filter !== "string" || !filter.trim()) return () => true;
  const f = filter.trim().replace(/\\/g, "/");
  if (!/[*?]/.test(f)) return (p) => p.replace(/\\/g, "/").toLowerCase().includes(f.toLowerCase());
  const re = new RegExp(
    "^" +
      f
        .split(/(\*\*\/?|\*|\?)/)
        .map((t) => (t === "**/" || t === "**" ? ".*" : t === "*" ? "[^/]*" : t === "?" ? "[^/]" : t.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
        .join("") +
      "$",
    "i",
  );
  // A bare "*.py" matches at any depth.
  const anyDepth = !f.includes("/");
  return (p) => {
    const n = p.replace(/\\/g, "/");
    return re.test(n) || (anyDepth && re.test(n.slice(n.lastIndexOf("/") + 1)));
  };
}

/** edit_file: the new text, or why it can't be applied. */
// Code files where trailing spaces mean nothing (Markdown's mean a line break).
const TIDY_EXT = /\.(py|pyi|ts|tsx|js|jsx|mjs|cjs|go|rs|java|kt|cs|c|h|cpp|hpp|rb|php|swift|css|scss|html|sql|sh|toml|ya?ml|json)$/i;

/**
 * The model's code with the whitespace reviewers kept flagging fixed:
 * trailing spaces on the lines it wrote, and a missing final newline. Only
 * its own text: an edit's new_text, or a whole file it writes.
 */
export function tidyWhitespace(rel: string, text: string, wholeFile: boolean): string {
  if (!TIDY_EXT.test(rel)) return text;
  let t = text.replace(/[ \t]+(?=\r?\n)/g, "");
  if (wholeFile) {
    t = t.replace(/[ \t]+$/, "");
    if (t && !t.endsWith("\n")) t += "\n";
  }
  return t;
}

export function applyEdit(text: string, oldText: unknown, newText: unknown): { ok: true; text: string } | { ok: false; error: string } {
  if (typeof oldText !== "string" || oldText === "") return { ok: false, error: "old_text is required (use write_file to create a file)" };
  if (typeof newText !== "string") return { ok: false, error: "new_text is required" };
  // Files on Windows may use CRLF while the model writes LF: match on LF, keep the file's style.
  const crlf = text.includes("\r\n");
  const doc = crlf ? text.replace(/\r\n/g, "\n") : text;
  const find = oldText.replace(/\r\n/g, "\n");
  const first = doc.indexOf(find);
  if (first === -1) return { ok: false, error: "old_text was not found in the file. Read the file again and copy the text exactly, including indentation." };
  if (doc.indexOf(find, first + 1) !== -1) return { ok: false, error: "old_text appears more than once. Include more surrounding lines so it is unique." };
  const out = doc.slice(0, first) + newText.replace(/\r\n/g, "\n") + doc.slice(first + find.length);
  return { ok: true, text: crlf ? out.replace(/\n/g, "\r\n") : out };
}

export type DiffLine = { kind: "same" | "add" | "del"; text: string };

/**
 * A line diff for showing a proposed change: common lines at the start and end
 * are trimmed to `context` lines, and the middle is diffed with LCS when it's
 * small enough (else shown as removed-then-added).
 */
export function lineDiff(before: string, after: string, context = 3): DiffLine[] {
  const a = before.replace(/\r\n?/g, "\n").split("\n");
  const b = after.replace(/\r\n?/g, "\n").split("\n");
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const out: DiffLine[] = a.slice(Math.max(0, pre - context), pre).map((text) => ({ kind: "same", text }));
  if (am.length * bm.length <= 250_000) {
    const n = am.length;
    const m = bm.length;
    const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = am[i] === bm[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) {
        out.push({ kind: "same", text: am[i] });
        i++;
        j++;
      } else if (i < n && (j === m || dp[i + 1][j] >= dp[i][j + 1])) out.push({ kind: "del", text: am[i++] });
      else out.push({ kind: "add", text: bm[j++] });
    }
  } else {
    out.push(...am.map((text) => ({ kind: "del" as const, text })), ...bm.map((text) => ({ kind: "add" as const, text })));
  }
  out.push(...a.slice(a.length - suf, Math.min(a.length, a.length - suf + context)).map((text) => ({ kind: "same" as const, text })));
  return out;
}

/** "+3 −1" for a change summary. */
export function diffStat(diff: DiffLine[]): { added: number; removed: number } {
  return { added: diff.filter((d) => d.kind === "add").length, removed: diff.filter((d) => d.kind === "del").length };
}

/** Caps a tool result so one huge file or search can't fill the model's context. */
export function clip(text: string, max = 24_000): string {
  return text.length <= max ? text : text.slice(0, max) + `\n… (cut off: ${text.length - max} more characters)`;
}
