// The debug configuration for one test, made from the arguments that run it
// (runners.ts), so both always mean the same test. Pure: tested in
// tests.test.ts.

import type { DebugConfig } from "../../debug/config";
import type { Suite } from "./runners";

/** Long enough to sit at a breakpoint: a test's own time limit would end it. */
const NO_LIMIT = "86400000";

/**
 * `dir` is the suite's folder and `python` its Python. `file` (absolute) is
 * the one the test is in, when that's known: Rust test names repeat between
 * files. Null if this suite's tests can't be debugged one at a time.
 */
export function debugConfigFor(suite: Suite, args: string[], at: { name: string; dir: string; python?: string; file?: string }): DebugConfig | null {
  const base = { name: at.name, cwd: at.dir, source: "detected" as const };
  switch (suite.kind) {
    case "vitest":
      return { ...base, type: "node", runtimeExecutable: suite.program, runtimeArgs: [...args, "--no-file-parallelism", `--test-timeout=${NO_LIMIT}`, `--hook-timeout=${NO_LIMIT}`] };
    case "jest":
      return { ...base, type: "node", runtimeExecutable: suite.program, runtimeArgs: [...args.filter((a) => a !== "--json"), "--runInBand", `--testTimeout=${NO_LIMIT}`] };
    case "pytest":
    case "unittest":
    case "django": {
      const python = { ...base, type: "python" as const, python: at.python };
      return args[0] === "-m" ? { ...python, module: args[1], args: args.slice(2) } : { ...python, program: args[0], args: args.slice(1), django: true };
    }
    case "go": {
      const run = args.indexOf("-run");
      const pkg = args[args.length - 1].replace(/^\.\/?/, "");
      const cwd = pkg ? `${at.dir}/${pkg}`.replace(/\/$/, "") : at.dir;
      return { ...base, cwd, type: "go", goTest: true, program: cwd, args: ["-test.v", ...(run < 0 ? [] : ["-test.run", args[run + 1]])] };
    }
    case "cargo": {
      const name = args[suite.args.length];
      return name ? { ...base, type: "lldb", cargoTest: { name, exact: args.includes("--exact"), file: at.file } } : null;
    }
    case "other":
      return null;
  }
}

export interface CargoTests {
  /** The program holding these tests. */
  path: string;
  cwd: string;
  tests: string[];
}

/** The test program with this test in it, and the test's full name. */
export function pickCargoTest(built: CargoTests[], want: { name: string; exact: boolean; file?: string }): { path: string; cwd: string; test: string } | null {
  const all = built.flatMap((b) => b.tests.filter((t) => t === want.name || (!want.exact && t.endsWith(`::${want.name}`))).map((test) => ({ path: b.path, cwd: b.cwd, test })));
  if (all.length < 2 || !want.file) return all[0] ?? null;
  // src/net/parse.rs holds net::parse::…, and tests/api.rs is a program called api-….
  const stem = want.file.replace(/(\/(mod|lib|main))?\.rs$/, "").split("/").pop()!;
  const inPackage = all.filter((t) => want.file!.startsWith(t.cwd + "/"));
  const near = inPackage.length ? inPackage : all;
  return near.find((t) => t.test.split("::").includes(stem)) ?? near.find((t) => t.path.split("/").pop()!.startsWith(`${stem.replace(/-/g, "_")}-`)) ?? near[0];
}
