// Debug configurations and debug adapters (pure parts, unit-tested).
//
// Debug configurations live in the same .perihelion/run.json as run configurations;
// an entry with a "type" is a debug configuration:
//
//   { "name": "Debug server", "type": "python", "program": "manage.py",
//     "args": ["runserver", "--noreload"], "django": true }
//   { "name": "Debug API", "type": "go", "program": "./cmd/api" }
//
// "request": "attach" debugs a program that's already running instead:
//
//   { "name": "Attach to server", "type": "python", "request": "attach", "port": 5678 }
//       (start it with: python -m debugpy --listen 5678 manage.py runserver --noreload)
//   { "name": "Attach to API", "type": "go", "request": "attach", "processId": 4242 }
//       (no processId: Perihelion asks for one)
//
// To add a language: one entry in ADAPTERS (how to start the adapter, how to
// turn a configuration into its "launch" arguments) and a detection rule.

import { isLocalPath } from "../api";
import { stripJsonc } from "../settings";

export type DebugType = "python" | "go" | "lldb" | "node";

export interface DebugConfig {
  name: string;
  type: DebugType;
  /** "launch" (the default) starts the program; "attach" joins one that's running. */
  request?: "launch" | "attach";
  /** Python attach: where `debugpy --listen` is waiting. Default 127.0.0.1:5678. */
  host?: string;
  port?: number;
  /** Go attach: the running program's process id. */
  processId?: number;
  /** A file (python) or package directory (go), relative to the project or absolute. "${file}" works. */
  program?: string;
  /** Python only: run a module (`-m pytest`) instead of a file. */
  module?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Python: Django-aware debugging (templates, autoreload off). */
  django?: boolean;
  /** Python: step into library code too. Default false ("just my code"). */
  allCode?: boolean;
  /**
   * lldb (Rust): build with `cargo build` first and debug what it produced.
   * `true`, or the binary to pick when there are several (`"cargo": "server"`).
   */
  cargo?: boolean | string;
  /** lldb: build the project's tests and debug this one (the Tests panel sets it). */
  cargoTest?: { name: string; exact: boolean; file?: string };
  /** Go: `program` is a package whose tests to debug. */
  goTest?: boolean;
  /** Python: use this one instead of the project's. */
  python?: string;
  /** Node: run through a package manager instead of `node <program>` (`"npm"` + `["run", "dev"]`). */
  runtimeExecutable?: string;
  runtimeArgs?: string[];
  source?: "run.json" | "detected";
}

export interface AdapterSpec {
  label: string;
  /** How to start the adapter process, given the project's interpreter/tool paths. */
  command: (t: Tools) => { command: string; args: string[]; tcp: boolean };
  /** What to run if the adapter is missing. */
  installHint: (t: Tools) => string;
  /** Recognises the adapter-missing error from its exit/log output. */
  missing: (log: string) => boolean;
  /** The body of DAP's "launch" request. */
  launch: (c: DebugConfig, root: string, file: string | null, t: Tools) => Record<string, unknown>;
  /** The body of DAP's "attach" request. */
  attach: (c: DebugConfig, root: string) => Record<string, unknown>;
  /**
   * For an attach that joins an adapter already running (debugpy started
   * with --listen runs its own): the address to connect to, instead of
   * starting the adapter with `command`.
   */
  connectTo?: (c: DebugConfig) => string;
  /** File extensions whose breakpoints this adapter should receive. */
  extensions: string[];
}

export interface Tools {
  /** The project's .venv python if there is one, else python3. */
  python: string;
  /** js-debug's dapDebugServer.js, once installed (~/.perihelion/debug-adapters). */
  jsDebug?: string | null;
}

const resolve = (p: string | undefined, root: string, file: string | null) => {
  if (!p) return undefined;
  const v = p.replace(/\$\{file\}/g, file ?? "").replace(/\$\{workspaceFolder\}/g, root);
  return isLocalPath(v) ? v : `${root}/${v.replace(/^\.\//, "")}`;
};

const NODE_EXTENSIONS = ["js", "mjs", "cjs", "ts", "mts", "cts", "jsx", "tsx"];

export const NODE_ADAPTER: AdapterSpec = {
  // Microsoft's js-debug, the debugger inside VS Code, run as a DAP server.
  label: "Node (js-debug)",
  command: (t) => ({ command: "node", args: [t.jsDebug ?? "", "0", "127.0.0.1"], tcp: true }),
  installHint: () => "",
  missing: (log) => /Cannot find module|couldn't start `node`/.test(log),
  launch: (c, root, file) => ({
    type: "pwa-node",
    request: "launch",
    name: c.name,
    ...(c.runtimeExecutable ? { runtimeExecutable: c.runtimeExecutable, runtimeArgs: c.runtimeArgs ?? [] } : { program: resolve(c.program ?? "${file}", root, file) }),
    args: c.args ?? [],
    cwd: resolve(c.cwd, root, file) ?? root,
    env: c.env ?? {},
    console: "integratedTerminal",
    skipFiles: ["<node_internals>/**"],
    // Packages rarely ship their source maps; looking for them fills the console with complaints.
    resolveSourceMapLocations: ["**", "!**/node_modules/**"],
    // Child processes and workers get their own sessions (startDebugging).
    autoAttachChildProcesses: true,
  }),
  attach: (c) => ({ type: "pwa-node", request: "attach", name: c.name, address: c.host ?? "127.0.0.1", port: c.port ?? 9229, skipFiles: ["<node_internals>/**"] }),
  extensions: NODE_EXTENSIONS,
};

export const ADAPTERS: Record<DebugType, AdapterSpec> = {
  python: {
    label: "Python (debugpy)",
    command: (t) => ({ command: t.python, args: ["-m", "debugpy.adapter"], tcp: false }),
    installHint: (t) => `${t.python} -m pip install debugpy`,
    missing: (log) => /No module named debugpy/.test(log),
    launch: (c, root, file, t) => ({
      type: "python",
      request: "launch",
      name: c.name,
      ...(c.module ? { module: c.module } : { program: resolve(c.program ?? "${file}", root, file) }),
      args: c.args ?? [],
      cwd: resolve(c.cwd, root, file) ?? root,
      env: c.env ?? {},
      python: t.python,
      // The program runs in a Perihelion terminal tab (we answer runInTerminal).
      console: "integratedTerminal",
      justMyCode: !c.allCode,
      django: !!c.django,
      redirectOutput: false,
      showReturnValue: true,
    }),
    connectTo: (c) => `${c.host ?? "127.0.0.1"}:${c.port ?? 5678}`,
    attach: (c, root) => ({
      type: "python",
      request: "attach",
      name: c.name,
      connect: { host: c.host ?? "127.0.0.1", port: c.port ?? 5678 },
      // Same machine, same files: no path mapping needed beyond the folder.
      pathMappings: [{ localRoot: root, remoteRoot: root }],
      justMyCode: !c.allCode,
      django: !!c.django,
      showReturnValue: true,
    }),
    extensions: ["py"],
  },
  go: {
    label: "Go (Delve)",
    command: () => ({ command: "dlv", args: ["dap", "--listen=127.0.0.1:0"], tcp: true }),
    installHint: () => "go install github.com/go-delve/delve/cmd/dlv@latest",
    missing: (log) => /couldn't start `dlv`/.test(log),
    launch: (c, root, file) => ({
      type: "go",
      request: "launch",
      name: c.name,
      mode: c.goTest ? "test" : "debug",
      program: resolve(c.program ?? ".", root, file),
      // Build where the package is, which may be another module than the project's.
      ...(c.goTest ? { dlvCwd: resolve(c.cwd, root, file) ?? root } : {}),
      args: c.args ?? [],
      cwd: resolve(c.cwd, root, file) ?? root,
      env: c.env ?? {},
      console: "integratedTerminal",
    }),
    attach: (c) => ({ type: "go", request: "attach", name: c.name, mode: "local", processId: c.processId }),
    extensions: ["go"],
  },
  lldb: {
    // Xcode's (and the Command Line Tools') LLDB speaks DAP on stdin/stdout.
    label: "Rust / C (LLDB)",
    command: () => ({ command: "xcrun", args: ["lldb-dap"], tcp: false }),
    installHint: () => "xcode-select --install",
    missing: (log) => /unable to find utility "lldb-dap"|couldn't start `xcrun`/.test(log),
    launch: (c, root, file) => ({
      type: "lldb",
      request: "launch",
      name: c.name,
      program: resolve(c.program ?? "${file}", root, file),
      args: c.args ?? [],
      cwd: resolve(c.cwd, root, file) ?? root,
      env: Object.entries(c.env ?? {}).map(([k, v]) => `${k}=${v}`),
      stopOnEntry: false,
      // LLDB starts the program itself; its output arrives in the Debug
      // Console. (lldb-dap's run-in-terminal handshake times out here.)
    }),
    attach: (c) => ({ type: "lldb", request: "attach", name: c.name, pid: c.processId }),
    extensions: ["rs", "c", "h", "cc", "cpp", "cxx", "hpp", "m", "mm", "swift", "zig"],
  },
  node: NODE_ADAPTER,
};


/** The binary to debug from `cargo build`'s output: the one named in `cargo`, else the only (or first) bin. */
export function pickCargoBinary(bins: { name: string; kind: string; path: string }[], cargo: boolean | string | undefined) {
  if (typeof cargo === "string") return bins.find((b) => b.name === cargo) ?? null;
  return bins.find((b) => b.kind === "bin") ?? bins[0] ?? null;
}

export function debugTypeForFile(path: string | null): DebugType | null {
  const ext = path?.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (ext && NODE_EXTENSIONS.includes(ext)) return "node";
  return ext === "py" ? "python" : ext === "go" ? "go" : null;
}

/** Debug configurations from .perihelion/run.json (entries with a "type"). */
export function parseDebugConfigs(text: string): DebugConfig[] {
  const data = JSON.parse(stripJsonc(text));
  const list: unknown[] = Array.isArray(data) ? data : data?.configurations ?? [];
  return list.flatMap((x) => {
    const o = x as Partial<DebugConfig>;
    if (typeof o?.name !== "string" || !o.type || !(o.type in ADAPTERS)) return [];
    if (o.request !== undefined && o.request !== "launch" && o.request !== "attach") return [];
    return [{ ...o, name: o.name, type: o.type, source: "run.json" as const }];
  });
}

/** Sensible defaults when run.json has none. */
export function detectDebugConfigs(names: Set<string>, activeFile: string | null): DebugConfig[] {
  const out: DebugConfig[] = [];
  const t = debugTypeForFile(activeFile);
  if (t) out.push({ name: "Debug current file", type: t, program: t === "go" ? "${file}" : "${file}", source: "detected" });
  if (names.has("manage.py")) {
    out.push({ name: "Debug Django runserver", type: "python", program: "manage.py", args: ["runserver", "--noreload"], django: true, source: "detected" });
    out.push({ name: "Debug Django tests", type: "python", program: "manage.py", args: ["test"], django: true, source: "detected" });
  }
  if (names.has("go.mod")) out.push({ name: "Debug go run .", type: "go", program: ".", source: "detected" });
  if (names.has("Cargo.toml")) out.push({ name: "Debug cargo run", type: "lldb", cargo: true, source: "detected" });
  // Joining something already running, for either language the project uses.
  const py = t === "python" || names.has("manage.py") || names.has("pyproject.toml") || names.has("requirements.txt");
  if (py) out.push({ name: "Attach to Python (debugpy on port 5678)", type: "python", request: "attach", port: 5678, django: names.has("manage.py"), source: "detected" });
  if (t === "go" || names.has("go.mod")) out.push({ name: "Attach to a Go process…", type: "go", request: "attach", source: "detected" });
  if (names.has("Cargo.toml")) out.push({ name: "Attach to a process with LLDB…", type: "lldb", request: "attach", source: "detected" });
  if (t === "node" || names.has("package.json")) out.push({ name: "Attach to Node (--inspect on port 9229)", type: "node", request: "attach", port: 9229, source: "detected" });
  return out;
}

// ---------------- run configurations → debug configurations ----------------

/**
 * Splits a command line into words the way the shell would for simple
 * commands (quotes, backslashes). Returns null for anything with shell
 * operators (pipes, &&, redirects, $(…)): that isn't one program to debug.
 */
export function splitCommand(cmd: string): string[] | null {
  const words: string[] = [];
  let cur = "";
  let has = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < cmd.length) cur += cmd[++i];
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      has = true;
    } else if (ch === "\\" && i + 1 < cmd.length) {
      cur += cmd[++i];
      has = true;
    } else if (/\s/.test(ch)) {
      if (has) words.push(cur);
      cur = "";
      has = false;
    } else if ("|&;<>`".includes(ch) || (ch === "$" && cmd[i + 1] === "(")) {
      return null;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (quote) return null;
  if (has) words.push(cur);
  return words;
}

const isPython = (w: string) => w === "${python}" || /(^|\/)python[\d.]*$/.test(w);

/**
 * "Debug: <name>" for a run configuration whose command runs one Python
 * script or module, or `go run <package>`; null for anything else (npm
 * scripts, make, pipelines). `FOO=1 cmd` prefixes become env.
 */
export function debugFromRun(c: { name: string; command: string; cwd?: string; env?: Record<string, string> }): DebugConfig | null {
  const words = splitCommand(c.command);
  if (!words?.length) return null;
  const env: Record<string, string> = { ...c.env };
  while (words.length && /^[A-Za-z_]\w*=/.test(words[0])) {
    const w = words.shift()!;
    env[w.slice(0, w.indexOf("="))] = w.slice(w.indexOf("=") + 1);
  }
  const base = { name: `Debug: ${c.name}`, cwd: c.cwd, env: Object.keys(env).length ? env : undefined, source: "detected" as const };
  const [exe, ...rest] = words;
  if (exe && isPython(exe)) {
    // Interpreter flags (-u, -X dev…) don't change what we debug; skip them.
    while (rest[0]?.startsWith("-") && rest[0] !== "-m") rest.splice(0, rest[0] === "-X" || rest[0] === "-W" ? 2 : 1);
    if (rest[0] === "-m" && rest[1]) return { ...base, type: "python", module: rest[1], args: rest.slice(2) };
    const [program, ...args] = rest;
    if (!program?.endsWith(".py")) return null;
    const django = /(^|\/)manage\.py$/.test(program);
    // Django's autoreloader runs the code in a child process the debugger never sees.
    if (django && args[0] === "runserver" && !args.includes("--noreload")) args.push("--noreload");
    return { ...base, type: "python", program, args, django: django || undefined };
  }
  if (exe === "node" || exe === "tsx") {
    // node [flags] file.js args: flags like --watch don't change what we debug.
    while (rest[0]?.startsWith("-")) rest.shift();
    const [program, ...args] = rest;
    if (!program || !/\.(m|c)?[jt]sx?$/.test(program)) return null;
    return { ...base, type: "node", program, args, ...(exe === "tsx" ? { runtimeExecutable: "tsx", runtimeArgs: [program, ...args], program: undefined, args: [] } : {}) };
  }
  if ((exe === "npm" || exe === "pnpm" || exe === "yarn" || exe === "bun") && rest.length) {
    // npm run dev / pnpm dev: js-debug runs the package manager and follows node into it.
    return { ...base, type: "node", runtimeExecutable: exe, runtimeArgs: rest };
  }
  if (exe === "cargo" && rest[0] === "run") {
    // cargo run [--bin name] [-- args]: build, then debug the binary.
    const dash = rest.indexOf("--");
    const opts = dash === -1 ? rest.slice(1) : rest.slice(1, dash);
    const bin = opts.includes("--bin") ? opts[opts.indexOf("--bin") + 1] : undefined;
    if (opts.some((o, i) => o.startsWith("-") && o !== "--bin" && opts[i - 1] !== "--bin" && o !== "--quiet" && o !== "-q")) return null;
    return { ...base, type: "lldb", cargo: bin ?? true, args: dash === -1 ? [] : rest.slice(dash + 1) };
  }
  if (exe === "go" && rest[0] === "run" && rest[1] && !rest[1].startsWith("-")) {
    return { ...base, type: "go", program: rest[1], args: rest.slice(2) };
  }
  return null;
}

/** Same program, module and arguments: two entries that would debug the same thing. */
export function sameDebugTarget(a: DebugConfig, b: DebugConfig): boolean {
  const norm = (p?: string) => p?.replace(/^\.\//, "");
  return (
    a.type === b.type &&
    (a.request ?? "launch") === (b.request ?? "launch") &&
    norm(a.program) === norm(b.program) &&
    a.module === b.module &&
    a.port === b.port &&
    a.processId === b.processId &&
    a.cargo === b.cargo &&
    a.runtimeExecutable === b.runtimeExecutable &&
    JSON.stringify(a.runtimeArgs ?? []) === JSON.stringify(b.runtimeArgs ?? []) &&
    JSON.stringify(a.args ?? []) === JSON.stringify(b.args ?? [])
  );
}
