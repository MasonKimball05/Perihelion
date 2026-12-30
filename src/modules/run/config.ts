// Run configurations: the pure parts (parsing, detection, variables), kept
// free of I/O so they're unit-tested in src/logic.test.ts.
//
// A project's configurations live in <project>/.perihelion/run.json (JSON with
// comments), so they can be committed and shared:
//
//   {
//     "configurations": [
//       { "name": "Django server", "command": "${python} manage.py runserver" },
//       { "name": "Tests", "command": "${python} manage.py test", "env": { "DJANGO_DEBUG": "1" } }
//     ]
//   }
//
// Without the file, Perihelion suggests configurations from what it finds in the
// project (manage.py, package.json scripts, Cargo.toml, go.mod, a Makefile).

import { stripJsonc } from "../../settings";
import { displayBinding } from "../../keys";

export interface RunConfig {
  name: string;
  /** Run in your login shell; may use the variables below. */
  command: string;
  /** Folder to run in; defaults to the project. Variables allowed. */
  cwd?: string;
  env?: Record<string, string>;
  /** Where it came from, shown in the picker. */
  source?: "run.json" | "detected" | "file";
}

/** What detection looks at: the project's top-level entries and a few files. */
export interface ProjectFacts {
  names: Set<string>;
  packageJson?: { scripts?: Record<string, string> } | null;
  makefile?: string | null;
}

export function parseRunFile(text: string): RunConfig[] {
  const data = JSON.parse(stripJsonc(text));
  const list = Array.isArray(data) ? data : data?.configurations;
  if (!Array.isArray(list)) throw new Error('run.json needs a "configurations" list');
  // Entries with a "type" and no "command" are debug configurations (src/debug/config.ts).
  const runnable = list.filter((c: unknown) => !((c as { type?: unknown })?.type && (c as { command?: unknown }).command === undefined));
  return runnable.map((c: unknown, i: number) => {
    const o = c as Partial<RunConfig>;
    if (typeof o?.name !== "string" || typeof o?.command !== "string") {
      throw new Error(`configuration ${i + 1} needs a "name" and a "command"`);
    }
    return { name: o.name, command: o.command, cwd: o.cwd, env: o.env, source: "run.json" as const };
  });
}

/** Make targets worth offering: named rules, not files, patterns or hidden ones. */
export function makeTargets(makefile: string): string[] {
  const out: string[] = [];
  for (const m of makefile.matchAll(/^([A-Za-z][\w-]*)\s*:(?!=)/gm)) if (!out.includes(m[1])) out.push(m[1]);
  return out.slice(0, 8);
}

export function detect(f: ProjectFacts): RunConfig[] {
  const out: RunConfig[] = [];
  const add = (name: string, command: string) => out.push({ name, command, source: "detected" });
  if (f.names.has("manage.py")) {
    add("Django: runserver", "${python} manage.py runserver");
    add("Django: test", "${python} manage.py test");
  }
  const scripts = f.packageJson?.scripts ?? {};
  const pm = f.names.has("pnpm-lock.yaml") ? "pnpm" : f.names.has("yarn.lock") ? "yarn" : f.names.has("bun.lockb") || f.names.has("bun.lock") ? "bun" : "npm";
  // The usual "start the thing" scripts first.
  const order = ["dev", "start", "app", "serve", "test", "build"];
  const names = Object.keys(scripts).sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));
  for (const s of names) add(`${pm}: ${s}`, pm === "npm" ? `npm run ${s}` : `${pm} ${s}`);
  if (f.names.has("Cargo.toml")) {
    add("cargo run", "cargo run");
    add("cargo test", "cargo test");
  }
  if (f.names.has("go.mod")) {
    add("go run .", "go run .");
    add("go test ./...", "go test ./...");
  }
  if (f.makefile) for (const t of makeTargets(f.makefile)) add(`make ${t}`, `make ${t}`);
  if (!f.names.has("manage.py")) {
    for (const entry of ["main.py", "app.py", "run.py"]) if (f.names.has(entry)) add(`python ${entry}`, `\${python} ${entry}`);
  }
  return out;
}

/** "Run current file", for file types Perihelion knows how to run. */
export function currentFileConfig(path: string | null): RunConfig | null {
  if (!path) return null;
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const runners: Record<string, string> = {
    py: "${python} ${file}",
    js: "node ${file}",
    mjs: "node ${file}",
    ts: "npx tsx ${file}",
    go: "go run ${file}",
    rb: "ruby ${file}",
    sh: "bash ${file}",
    zsh: "zsh ${file}",
  };
  const command = runners[ext];
  return command ? { name: "Current file", command, source: "file" } : null;
}

/** Quotes a value for zsh/bash if it needs it ("my file.py" → 'my file.py'). */
export function shellQuote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

export interface RunVars {
  workspaceFolder: string;
  file: string | null;
  python: string;
}

/**
 * Fills ${workspaceFolder}, ${file}, ${fileDirname}, ${fileBasename} and
 * ${python}. Paths are shell-quoted when `quote` is set (in commands, not in cwd).
 */
export function expand(template: string, v: RunVars, quote = true): string {
  const q = (s: string) => (quote ? shellQuote(s) : s);
  return template.replace(/\$\{(\w+)\}/g, (whole, name: string) => {
    switch (name) {
      case "workspaceFolder":
        return q(v.workspaceFolder);
      case "python":
        return q(v.python);
      case "file":
      case "fileDirname":
      case "fileBasename": {
        if (!v.file) throw new Error(`${whole} needs an open file`);
        const value = name === "file" ? v.file : name === "fileDirname" ? v.file.slice(0, v.file.lastIndexOf("/")) : v.file.slice(v.file.lastIndexOf("/") + 1);
        return q(value);
      }
      default:
        return whole; // leave unknown ${...} for the shell
    }
  });
}

/** A starting run.json: the detected configurations, with a few comments. */
export function runFileTemplate(detected: RunConfig[]): string {
  const configs = detected.length ? detected : [{ name: "Hello", command: "echo hello" }];
  const body = configs.map((c) => `    { "name": ${JSON.stringify(c.name)}, "command": ${JSON.stringify(c.command)} }`).join(",\n");
  return `// Run configurations for this project. ${displayBinding("Mod-r")} runs the selected one in a terminal
// tab; ⌥⌘R picks another. Variables: \${workspaceFolder}, \${file},
// \${fileDirname}, \${fileBasename}, and \${python} (the project's .venv python
// if there is one). Optional per entry: "cwd" and "env": { "NAME": "value" }.
{
  "configurations": [
${body}
  ]
}
`;
}
