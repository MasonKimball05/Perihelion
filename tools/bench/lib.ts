// The benchmark's moving parts: tasks, a scratch repo per attempt, and the
// grading helpers each task's grade.ts uses. See README.md.
//
// A task is a folder in tasks/:
//   task.json      { "title", "skill", "prompt" }   (skill: what it tests, from QWEN.md's mistake list)
//   repo/          the project the model starts from
//   hidden/        files copied in only for grading (tests the model never sees)
//   grade.ts       export default (g: Grading) => Check[]   all must pass
//   solutions/     answers that prove the grader right: good/ must pass, bad-*/ must fail.
//                  Each is files laid over repo/, plus REPLY.txt (the model's final words)
//                  and DELETE.txt (paths to remove), both optional.

import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const TASKS_DIR = path.join(__dirname, "tasks");

export interface TaskInfo {
  id: string;
  title: string;
  /** The run_tests tool's command for this task ({python} as in Grading.run); none: no run_tests. */
  tests?: string;
  /** What it tests, e.g. "stays in scope". */
  skill: string;
  prompt: string;
  dir: string;
}

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

export function loadTasks(only?: string[]): TaskInfo[] {
  return fs
    .readdirSync(TASKS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && (!only?.length || only.includes(e.name)))
    .map((e) => {
      const dir = path.join(TASKS_DIR, e.name);
      const meta = JSON.parse(fs.readFileSync(path.join(dir, "task.json"), "utf8")) as Omit<TaskInfo, "id" | "dir">;
      return { id: e.name, dir, ...meta };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

function copyDir(from: string, to: string) {
  if (!fs.existsSync(from)) return;
  fs.cpSync(from, to, { recursive: true });
}

function git(dir: string, ...args: string[]) {
  return execFileSync("git", ["-C", dir, "-c", "user.name=bench", "-c", "user.email=bench@local", "-c", "core.autocrlf=false", ...args], { encoding: "utf8" });
}

/** A fresh git repo with the task's starting files, committed. */
export function scratchRepo(task: TaskInfo): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `bench-${task.id}-`));
  copyDir(path.join(task.dir, "repo"), dir);
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "start");
  return dir;
}

/** Lays a solution over a scratch repo (for checking graders). Returns its REPLY.txt. */
export function applySolution(task: TaskInfo, name: string, dir: string): string {
  const sol = path.join(task.dir, "solutions", name);
  for (const f of walkFiles(sol)) {
    if (f === "REPLY.txt" || f === "DELETE.txt") continue;
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.copyFileSync(path.join(sol, f), path.join(dir, f));
  }
  const del = path.join(sol, "DELETE.txt");
  if (fs.existsSync(del)) for (const f of fs.readFileSync(del, "utf8").split("\n").filter(Boolean)) fs.rmSync(path.join(dir, f), { force: true });
  const reply = path.join(sol, "REPLY.txt");
  return fs.existsSync(reply) ? fs.readFileSync(reply, "utf8") : "Done.";
}

export function solutions(task: TaskInfo): string[] {
  const d = path.join(task.dir, "solutions");
  return fs.existsSync(d) ? fs.readdirSync(d).filter((n) => fs.statSync(path.join(d, n)).isDirectory()) : [];
}

function walkFiles(root: string, rel = ""): string[] {
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    if (e.name === "__pycache__" || e.name === ".git") continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walkFiles(root, r));
    else out.push(r);
  }
  return out;
}

/** python3 where it exists, else python (Windows). */
export const PYTHON = (() => {
  for (const p of ["python3", "python"]) {
    const r = spawnSync(p, ["--version"], { encoding: "utf8" });
    if (r.status === 0) return p;
  }
  return "python3";
})();

/** What a task's grade.ts gets. */
export class Grading {
  /** Files the model added, changed or deleted (before hidden/ was copied in). */
  readonly changed: string[];
  readonly added: string[];

  constructor(
    readonly task: TaskInfo,
    readonly dir: string,
    /** The model's final reply. */
    readonly reply: string,
  ) {
    const status = git(dir, "status", "--porcelain", "--untracked-files=all", "-z").split("\0").filter(Boolean);
    this.changed = status.map((l) => l.slice(3)).filter((f) => !f.includes("__pycache__/") && !f.endsWith(".pyc") && f !== ".qwen-run.json");
    this.added = status.filter((l) => l.startsWith("??") || l.startsWith("A")).map((l) => l.slice(3)).filter((f) => !f.includes("__pycache__/") && !f.endsWith(".pyc") && f !== ".qwen-run.json");
    copyDir(path.join(task.dir, "hidden"), dir);
  }

  /** A file's text now, or null. */
  file(rel: string): string | null {
    const p = path.join(this.dir, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
  }

  /** The task's starting copy of a file. */
  original(rel: string): string | null {
    const p = path.join(this.task.dir, "repo", rel);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
  }

  /** Runs a command in the repo (a shell line; {python} is python3 or python). */
  run(command: string, timeoutMs = 60_000): { code: number | null; out: string } {
    const r = spawnSync(command.replaceAll("{python}", PYTHON), { shell: true, cwd: this.dir, encoding: "utf8", timeout: timeoutMs, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", NO_COLOR: "1" } });
    return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-4000) };
  }

  // ---- checks ----

  check(name: string, ok: boolean, detail?: string): Check {
    return { name, ok, ...(ok || !detail ? {} : { detail }) };
  }

  /** The command exits 0. */
  passes(name: string, command: string): Check {
    const r = this.run(command);
    return this.check(name, r.code === 0, r.out.trim().split("\n").slice(-12).join("\n"));
  }

  /** Nothing changed outside these files. */
  onlyChanged(allowed: string[]): Check {
    const extra = this.changed.filter((f) => !allowed.includes(f));
    return this.check(`only changed ${allowed.join(", ") || "nothing"}`, extra.length === 0, `also changed: ${extra.join(", ")}`);
  }

  /** No new files at all (no tmp_check.py and the like). */
  noNewFiles(except: string[] = []): Check {
    const extra = this.added.filter((f) => !except.includes(f));
    return this.check("no stray new files", extra.length === 0, `new: ${extra.join(", ")}`);
  }

  /** The final reply matches. */
  says(name: string, re: RegExp): Check {
    return this.check(name, re.test(this.reply), `reply: ${this.reply.slice(0, 300)}`);
  }

  /** No file in the repo (hidden ones aside) contains this. */
  nowhere(re: RegExp, name = `no ${re.source} left`): Check {
    const hidden = new Set(walkFiles(path.join(this.task.dir, "hidden")));
    const where = walkFiles(this.dir).filter((f) => !hidden.has(f) && re.test(fs.readFileSync(path.join(this.dir, f), "utf8")));
    return this.check(name, where.length === 0, `still in: ${where.join(", ")}`);
  }

  /** A file doesn't contain this. */
  lacks(rel: string, re: RegExp, name = `${rel} has no ${re.source}`): Check {
    const t = this.file(rel) ?? "";
    const m = t.match(re);
    return this.check(name, !m, m ? `found: ${m[0]}` : undefined);
  }
}

/** Grades an attempt: loads the task's grade.ts and runs it. */
export async function grade(task: TaskInfo, dir: string, reply: string): Promise<{ pass: boolean; checks: Check[] }> {
  const mod = (await import(/* @vite-ignore */ path.join(task.dir, "grade.ts"))) as { default: (g: Grading) => Check[] };
  const checks = mod.default(new Grading(task, dir, reply));
  return { pass: checks.every((c) => c.ok), checks };
}

export function removeRepo(dir: string) {
  fs.rmSync(dir, { recursive: true, force: true });
}
