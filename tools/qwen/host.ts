// The local model outside the app: Perihelion's agent loop (src/modules/local-ai/
// agent.ts) with the project on disk and Ollama over HTTP. Shared by
// run.test.ts (one task, for Away and for trying things) and tools/bench
// (many tasks, scored).

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { Conversation, type ChatChunk, type ChatFn, type Item, type ToolHost } from "../../src/modules/local-ai/agent";
import { chooseCheck, chooseTests, outcome } from "../../src/modules/local-ai/check";
import TEMPLATE from "../../src/modules/local-ai/QWEN.template.md?raw";

const SKIP = new Set(["node_modules", ".git", "dist", "target", ".venv", "__pycache__"]);

export function walk(root: string, rel = "", acc: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(root, r, acc);
    else acc.push(r);
  }
  return acc;
}

/** The project as Perihelion's tools see it, on disk. */
export function nodeHost(root: string): ToolHost {
  return {
    root,
    listFiles: async () => walk(root),
    readText: async (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null),
    realPath: async (p) => {
      // Like Rust's real_path: resolve the part that exists.
      let at = p;
      const rest: string[] = [];
      while (!fs.existsSync(at)) {
        rest.unshift(path.basename(at));
        at = path.dirname(at);
      }
      return path.join(fs.realpathSync(at), ...rest);
    },
    search: async (q, regex) => {
      const re = regex ? new RegExp(q) : null;
      const hits: { path: string; line: number; text: string }[] = [];
      for (const f of walk(root)) {
        let text: string;
        try {
          text = fs.readFileSync(path.join(root, f), "utf8");
        } catch {
          continue;
        }
        text.split("\n").forEach((line, i) => {
          if (hits.length < 200 && (re ? re.test(line) : line.includes(q))) hits.push({ path: f, line: i + 1, text: line });
        });
      }
      return hits;
    },
    writeText: async (p, t) => {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, t);
    },
    hasUnsavedEdits: () => false,
    afterWrite: () => {},
    globalRules: async () => TEMPLATE,
  };
}

/** Ollama's /api/chat, streamed (what src-tauri/src/ollama.rs does in the app). */
export function ollamaChat(host: string): ChatFn {
  const base = host.replace(/\/+$/, "");
  return (req, onChunk) => {
    const ctl = new AbortController();
    const done = (async () => {
      const r = await fetch(`${base}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", "X-Homebase": "1" }, body: JSON.stringify({ ...req, stream: true }), signal: ctl.signal });
      if (!r.ok || !r.body) throw new Error(`Ollama: HTTP ${r.status} ${await r.text().catch(() => "")}`);
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const c = JSON.parse(line) as ChatChunk & { error?: string };
          if (c.error) throw new Error(c.error);
          onChunk(c);
        }
      }
    })();
    return { done, cancel: () => ctl.abort() };
  };
}

export interface RunOptions {
  host: string;
  model: string;
  contextLength?: number;
  maxToolCalls?: number;
  /** The check after changes; default: chosen from the project like the app does. "off": none. */
  check?: string;
  /** The run_tests tool's command; default: chosen from the project like the app does. "off": no run_tests. */
  tests?: string;
  /** false: a thinking model answers without thinking first. */
  think?: boolean;
  /** Called for each new item, for live progress. */
  onItem?: (i: Item) => void;
}

/** One task, start to finish, with every change applied without asking (use a throwaway copy). */
export async function runTask(dir: string, task: string, o: RunOptions) {
  const root = fs.realpathSync(dir);
  const started = Date.now();
  const c = new Conversation(ollamaChat(o.host), () => nodeHost(root), () => ({ model: o.model, contextLength: o.contextLength ?? 0, approval: { approve: "all", askFor: "", skipFor: "" }, maxToolCalls: o.maxToolCalls ?? 40, think: o.think }));
  // A throwaway copy: say yes to everything (build files ask even with approve "all").
  c.subscribe(() => {
    for (const i of c.items) if (i.kind === "tool" && i.status === "waiting") c.answer(i.id, true);
  });
  const shown = new Set<number>();
  // An assistant turn is added empty and fills in as it streams: show it once
  // it's done (10-23: every turn logged as "(no text)"), and hold what comes
  // after it so the log stays in order. By id, since turns can be removed.
  const show = (all: boolean) => {
    for (const i of c.items) {
      if (shown.has(i.id)) continue;
      if (i.kind === "assistant" && i.streaming && !all) return;
      shown.add(i.id);
      if (i.kind === "assistant" && !i.text.trim() && !i.thinking.trim()) continue; // only tool calls: their rows say it
      o.onItem!(i);
    }
  };
  if (o.onItem) c.subscribe(() => show(false));
  if (o.check !== "off") {
    c.checker = async (changed) => {
      const files = fs.readdirSync(root);
      const pkg = files.includes("package.json") ? fs.readFileSync(path.join(root, "package.json"), "utf8") : null;
      const command = o.check ?? chooseCheck("", files, pkg);
      if (!command) return null;
      const t = Date.now();
      // shell: true is /bin/sh here and cmd.exe on Windows (where homebase's Away runs this).
      const r = spawnSync(command, { shell: true, cwd: root, encoding: "utf8", timeout: 180_000, env: { ...process.env, CI: "1", NO_COLOR: "1" } });
      return outcome(command, { code: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}`, timedOut: !!r.error && /ETIMEDOUT/.test(String(r.error)), ms: Date.now() - t }, changed);
    };
  }
  // run_tests, as in the Local AI panel: without it the model writes scripts to run the tests itself.
  if (o.tests !== "off") {
    c.tester = {
      command: async () => {
        if (o.tests) return o.tests;
        const files = fs.readdirSync(root);
        const pkg = files.includes("package.json") ? fs.readFileSync(path.join(root, "package.json"), "utf8") : null;
        return chooseTests("", files, pkg);
      },
      run: async (command) => {
        const t = Date.now();
        const r = spawnSync(command, { shell: true, cwd: root, encoding: "utf8", timeout: 600_000, env: { ...process.env, CI: "1", NO_COLOR: "1" } });
        return { code: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}`, timedOut: !!r.error && /ETIMEDOUT/.test(String(r.error)), ms: Date.now() - t };
      },
    };
  }
  await c.send(task);
  if (o.onItem) show(true); // anything still held (a turn that never finished)
  return { conversation: c, items: c.items, usage: c.usage, ms: Date.now() - started };
}

/** One line per item, for whoever is watching. Shows the model's narration
 * (what it says before each tool call) and any thinking, not just the tool
 * names, so the log says why it did a thing and not only that it did it. */
export function itemLine(i: Item): string {
  const flat = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 300);
  let what: string;
  if (i.kind === "tool") what = `[tool] ${i.label}`;
  else if (i.kind === "check") what = `[check]`;
  else if (i.kind === "assistant") {
    const parts = [i.thinking.trim() && `(thinking) ${flat(i.thinking)}`, flat(i.text)].filter(Boolean);
    what = `[qwen] ${parts.join(" / ") || "(no text)"}`;
  } else what = `[${i.kind}] ${"text" in i ? flat(i.text) : ""}`;
  return `${new Date().toISOString().slice(11, 19)} ${what}`;
}

/** The model's last words (what it says it did). */
export function finalReply(items: Item[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "assistant" && it.text.trim()) return it.text.trim();
  }
  return "";
}
