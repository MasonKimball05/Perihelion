// Runs the local model on a task with Perihelion's own agent loop (agent.ts:
// the same tools, rules, loop guards and check after changes as the Local AI
// panel), outside the app, to see how it works and where it goes wrong.
// homebase's Away queue runs this too.
//
//   QWEN_DIR=/tmp/copy-of-a-repo  QWEN_TASK="…"  [QWEN_HOST=…] [QWEN_OUT=run.json] \
//     npx vitest run --config tools/qwen/vitest.config.ts
//
// QWEN_CHECK / QWEN_TESTS override the check after changes and the run_tests
// tool's command ("off" for none); by default they're chosen like the app does.
// QWEN_DIR should be a throwaway copy (every change is applied without
// asking); make it a git repo first and `git diff` afterwards to see what it
// did. Without QWEN_TASK this file does nothing, so it never runs by accident.
// The model plumbing is in host.ts (shared with tools/bench).

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { itemLine, runTask } from "./host";

const dir = process.env.QWEN_DIR ?? "";
const task = process.env.QWEN_TASK ?? "";
const host = process.env.QWEN_HOST ?? "http://my-pc:8090/ollama";
const model = process.env.QWEN_MODEL ?? "qwen3-coder:30b";
const out = process.env.QWEN_OUT ?? path.join(dir, ".qwen-run.json");

describe.skipIf(!task || !dir)("the local model on a task", () => {
  it("runs", async () => {
    const r = await runTask(dir, task, {
      host,
      model,
      contextLength: Number(process.env.QWEN_CTX ?? 0),
      think: process.env.QWEN_THINK === "off" ? false : undefined,
      maxToolCalls: Number(process.env.QWEN_MAX_CALLS ?? 40),
      check: process.env.QWEN_CHECK,
      tests: process.env.QWEN_TESTS,
      onItem: (i) => process.stdout.write(itemLine(i) + "\n"),
    });
    const root = fs.realpathSync(dir);
    const diff = (() => {
      try {
        return execFileSync("git", ["-C", root, "diff", "--stat"], { encoding: "utf8" }) + execFileSync("git", ["-C", root, "status", "--short"], { encoding: "utf8" });
      } catch {
        return "";
      }
    })();
    // messages and tools: exactly what Ollama was sent (the system prompt, the
    // nudges Perihelion added, tool results as the model saw them), for training
    // (homebase -export-training); items are what the panel shows.
    const c = r.conversation;
    fs.writeFileSync(out, JSON.stringify({ task, model, ms: r.ms, usage: r.usage, items: r.items, messages: c.messages, tools: c.toolsOff ? [] : c.offeredTools(), diff }, null, 1));
    process.stdout.write(`\nDone in ${Math.round(r.ms / 1000)} s. Transcript: ${out}\n${diff}\n`);
    expect(r.conversation.busy).toBe(false);
  });
});
