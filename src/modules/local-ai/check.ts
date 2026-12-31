// Phase 4, "check after changes": when the local model has finished a
// message in which changes were applied, Perihelion runs the project's check
// command (a type check, cargo check, …) and, if it reports errors in the
// files the model changed, hands those back so it fixes them before you
// see "done". The model can't run anything itself; this is how it finds out.
//
// The pure parts (which command, which errors matter, what the model is told)
// are tested in local-ai.test.ts. src-tauri/src/check.rs runs the command.

import { invoke } from "@tauri-apps/api/core";

export interface CheckOutcome {
  command: string;
  status: "passed" | "failed" | "error";
  output: string;
  /** Lines of the output about files the model changed. */
  relevant: string[];
  ms: number;
  /** Why it couldn't run, or why failures were left alone. */
  note?: string;
}

/** How many times one message goes back to the model with errors. */
export const MAX_CHECK_ROUNDS = 3;

/**
 * The command for a project, from what's at its top level. `setting` is
 * localAi.checkCommand: "" picks one, "off" turns checking off, anything
 * else is used as is. Returns null when there's nothing sensible to run.
 */
export function chooseCheck(setting: string, rootFiles: string[], packageJson: string | null): string | null {
  const s = setting.trim();
  if (s.toLowerCase() === "off") return null;
  if (s) return s;
  const has = (f: string) => rootFiles.includes(f);
  if (has("package.json") && packageJson) {
    try {
      const scripts = (JSON.parse(packageJson) as { scripts?: Record<string, string> }).scripts ?? {};
      for (const name of ["typecheck", "type-check", "check-types"]) if (scripts[name]) return `npm run --silent ${name}`;
    } catch {
      // Not valid JSON: fall through to tsconfig.
    }
  }
  // --no-install: never download a package called "tsc" that isn't TypeScript.
  if (has("tsconfig.json")) return "npx --no-install tsc --noEmit";
  if (has("Cargo.toml")) return "cargo check --quiet --message-format=short";
  // vet compiles everything without leaving a binary behind (go build would, for a main package).
  if (has("go.mod")) return "go vet ./...";
  if (has("pyproject.toml") || has("setup.py") || has("requirements.txt") || rootFiles.some((f) => f.endsWith(".py"))) {
    // Syntax errors and undefined names, plus the leftovers reviewers kept
    // flagging in the model's code (unused imports and variables, a name
    // defined twice). Only lines in files it changed are reported back.
    return "ruff check --output-format=concise --select=E9,F63,F7,F82,F401,F811,F841 .";
  }
  return null;
}

const MAX_RELEVANT = 40;

/** The output lines that name a file the model changed ("src/a.ts(3,1): error…", "./main.go:3:2: …"). */
export function relevantLines(output: string, changed: string[]): string[] {
  const paths = changed.map((p) => p.replace(/\\/g, "/").replace(/^\.\//, ""));
  const out: string[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\\/g, "/");
    if (paths.some((p) => new RegExp(`(^|[\\s"'(/.])${escape(p)}([:(,\\s]|$)`).test(line))) out.push(raw.trimEnd());
    if (out.length >= MAX_RELEVANT) break;
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The project's test command: localAi.testCommand ("" picks one, "off" none),
 * else its package.json "test" script (not npm's placeholder), cargo test,
 * go test or pytest.
 */
export function chooseTests(setting: string, rootFiles: string[], packageJson: string | null): string | null {
  const s = setting.trim();
  if (s.toLowerCase() === "off") return null;
  if (s) return s;
  const has = (f: string) => rootFiles.includes(f);
  if (has("package.json") && packageJson) {
    try {
      const test = (JSON.parse(packageJson) as { scripts?: Record<string, string> }).scripts?.test;
      if (test && !/no test specified/.test(test)) return "npm test --silent";
    } catch {
      // Not valid JSON.
    }
  }
  if (has("Cargo.toml")) return "cargo test --quiet";
  if (has("go.mod")) return "go test ./...";
  if (has("pytest.ini") || has("conftest.py") || has("pyproject.toml") || rootFiles.includes("tests")) return "python3 -m pytest -q";
  return null;
}

const MAX_TEST_OUTPUT = 8000;

/** What the model gets back from run_tests: the exit, and the end of the output (where the summary and failures are). */
export function testReport(command: string, run: { code: number | null; output: string; timedOut: boolean; ms: number }): string {
  const head = run.timedOut ? `\`${command}\` didn't finish in time and was stopped.` : `\`${command}\` ${run.code === 0 ? "passed" : `failed (exit code ${run.code})`} in ${(run.ms / 1000).toFixed(1)} s.`;
  let out = run.output.trim();
  if (out.length > MAX_TEST_OUTPUT) out = "… (earlier output cut)\n" + out.slice(-MAX_TEST_OUTPUT);
  return out ? `${head}\n\n${out}` : head;
}

/** Reads a finished run. */
export function outcome(command: string, run: { code: number | null; output: string; timedOut: boolean; ms: number }, changed: string[]): CheckOutcome {
  const base = { command, output: run.output, ms: run.ms };
  if (run.timedOut) return { ...base, status: "error", relevant: [], note: `It didn't finish in time, so its result is unknown.` };
  if (run.code === 0) return { ...base, status: "passed", relevant: [] };
  const relevant = relevantLines(run.output, changed);
  if (/command not found|is not recognized as|not found: |ENOENT|could not determine executable to run/i.test(run.output) && !relevant.length) {
    return { ...base, status: "error", relevant: [], note: `Couldn't run it here. Install the tool, or set a different command in Settings → Local AI.` };
  }
  return {
    ...base,
    status: "failed",
    relevant,
    note: relevant.length ? undefined : "It reported problems, but none in the files the model changed (they were probably there before).",
  };
}

/** What the model is told when its changes broke the check. */
export function checkFeedback(o: CheckOutcome): string {
  const others = o.output.split(/\r?\n/).filter((l) => l.trim()).length - o.relevant.length;
  return [
    `Perihelion ran \`${o.command}\` after your changes, and it reports errors in files you changed:`,
    "```",
    ...o.relevant,
    "```",
    ...(others > 0 ? [`(${others} more line${others === 1 ? "" : "s"} of output about other files, not shown.)`] : []),
    `Fix these, reading the files again first. If an error isn't caused by your change, say so instead of changing unrelated code.`,
  ].join("\n");
}

/** Runs it (src-tauri/src/check.rs). */
export async function runCheck(root: string, command: string, changed: string[]): Promise<CheckOutcome> {
  try {
    const run = await invoke<{ code: number | null; output: string; timedOut: boolean; ms: number }>("run_check", { root, command, timeoutSecs: 180 });
    return outcome(command, run, changed);
  } catch (e) {
    return { command, status: "error", output: "", relevant: [], ms: 0, note: String(e instanceof Error ? e.message : e) };
  }
}
