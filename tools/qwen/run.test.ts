// Runs the local model on a task with Loom's own agent loop (agent.ts:
// the same tools, rules, loop guards and check after changes as the Local AI
// panel), outside the app, to see how it works and where it goes wrong.
//
//   QWEN_DIR=/tmp/copy-of-a-repo  QWEN_TASK="…"  [QWEN_HOST=…] [QWEN_OUT=run.json] \
//     npx vitest run --config tools/qwen/vitest.config.ts
//
// QWEN_DIR should be a throwaway copy (every change is applied without
// asking); make it a git repo first and `git diff` afterwards to see what it
// did. Without QWEN_TASK this file does nothing, so it never runs by accident.

import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { Conversation, type ChatChunk, type ChatFn, type ToolHost } from "../../src/modules/local-ai/agent";
import { chooseCheck, outcome } from "../../src/modules/local-ai/check";
import TEMPLATE from "../../src/modules/local-ai/QWEN.template.md?raw";

const dir = process.env.QWEN_DIR ?? "";
const task = process.env.QWEN_TASK ?? "";
const host = (process.env.QWEN_HOST ?? "http://my-pc:8090/ollama").replace(/\/+$/, "");
const model = process.env.QWEN_MODEL ?? "qwen3-coder:30b";
const out = process.env.QWEN_OUT ?? path.join(dir, ".qwen-run.json");

const SKIP = new Set(["node_modules", ".git", "dist", "target", ".venv", "__pycache__"]);

function walk(root: string, rel = "", acc: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(root, r, acc);
    else acc.push(r);
  }
  return acc;
}

/** The project as Loom's tools see it, on disk. */
function nodeHost(root: string): ToolHost {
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
const chat: ChatFn = (req, onChunk) => {
  const ctl = new AbortController();
  const done = (async () => {
    const r = await fetch(`${host}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json", "X-Homebase": "1" }, body: JSON.stringify({ ...req, stream: true }), signal: ctl.signal });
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

describe.skipIf(!task || !dir)("the local model on a task", () => {
  it("runs", async () => {
    const root = fs.realpathSync(dir);
    const started = Date.now();
    const c = new Conversation(chat, () => nodeHost(root), () => ({ model, contextLength: Number(process.env.QWEN_CTX ?? 0), approval: { approve: "all", askFor: "", skipFor: "" }, maxToolCalls: Number(process.env.QWEN_MAX_CALLS ?? 40) }));
    // A throwaway copy: say yes to everything (build files ask even with approve "all").
    c.subscribe(() => {
      for (const i of c.items) if (i.kind === "tool" && i.status === "waiting") c.answer(i.id, true);
    });
    // Live progress for whoever is watching.
    let shown = 0;
    c.subscribe(() => {
      for (; shown < c.items.length; shown++) {
        const i = c.items[shown];
        const line = i.kind === "tool" ? `[tool] ${i.label}` : i.kind === "check" ? `[check]` : i.kind === "assistant" ? `[qwen]` : `[${i.kind}] ${"text" in i ? i.text.slice(0, 100) : ""}`;
        process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
      }
    });
    c.checker = async (changed) => {
      const files = fs.readdirSync(root);
      const pkg = files.includes("package.json") ? fs.readFileSync(path.join(root, "package.json"), "utf8") : null;
      const command = process.env.QWEN_CHECK ?? chooseCheck("", files, pkg);
      if (!command) return null;
      const t = Date.now();
      // shell: true is /bin/sh here and cmd.exe on Windows (where homebase's Away runs this).
      const r = spawnSync(command, { shell: true, cwd: root, encoding: "utf8", timeout: 180_000, env: { ...process.env, CI: "1", NO_COLOR: "1" } });
      return outcome(command, { code: r.status, output: `${r.stdout ?? ""}${r.stderr ?? ""}`, timedOut: !!r.error && /ETIMEDOUT/.test(String(r.error)), ms: Date.now() - t }, changed);
    };
    await c.send(task);
    const diff = (() => {
      try {
        return execFileSync("git", ["-C", root, "diff", "--stat"], { encoding: "utf8" }) + execFileSync("git", ["-C", root, "status", "--short"], { encoding: "utf8" });
      } catch {
        return "";
      }
    })();
    fs.writeFileSync(out, JSON.stringify({ task, model, ms: Date.now() - started, usage: c.usage, items: c.items, diff }, null, 1));
    process.stdout.write(`\nDone in ${Math.round((Date.now() - started) / 1000)} s. Transcript: ${out}\n${diff}\n`);
    expect(c.busy).toBe(false);
  });
});
