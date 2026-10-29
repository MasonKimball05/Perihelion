// Runs local models on the benchmark's tasks and scores them (see README.md).
//
//   BENCH_RUN=1 [BENCH_MODEL=qwen3-coder:30b] [BENCH_HOST=…] [BENCH_TASKS=fix-scope,false-premise] [BENCH_REPEAT=3] \
//     npx vitest run --config tools/bench/vitest.config.ts
//
// Writes results/<date>-<model>.md (and .json) next to this file.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "vitest";
import { finalReply, itemLine, runTask } from "../qwen/host";
import { grade, loadTasks, PYTHON, removeRepo, scratchRepo, type Check } from "./lib";

const on = process.env.BENCH_RUN === "1";
const host = process.env.BENCH_HOST ?? "http://my-pc:8090/ollama";
const models = (process.env.BENCH_MODEL ?? "qwen3-coder:30b").split(",").map((m) => m.trim()).filter(Boolean);
const repeat = Math.max(1, Number(process.env.BENCH_REPEAT ?? 1));
const only = (process.env.BENCH_TASKS ?? "").split(",").map((t) => t.trim()).filter(Boolean);
const keep = process.env.BENCH_KEEP === "1";
// BENCH_THINK=off: thinking models (qwen3) answer without thinking first, as qwen3-coder always does.
const think = process.env.BENCH_THINK === "off" ? false : undefined;

interface Attempt {
  task: string;
  skill: string;
  model: string;
  pass: boolean;
  checks: Check[];
  seconds: number;
  toolCalls: number;
  tokensIn: number;
  tokensOut: number;
  error?: string;
  reply: string;
  /** Every tool call as the model made it, for working out what went wrong (the .json only). */
  tools: { name: string; args?: Record<string, unknown>; status: string; result?: string }[];
  dir?: string;
}

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "-");

function report(model: string, attempts: Attempt[]): string {
  const tasks = [...new Set(attempts.map((a) => a.task))];
  // An attempt the model never got to finish (Ollama failed) says nothing
  // about its judgement: shown, but not scored.
  const scored = attempts.filter((a) => !a.error);
  const passed = scored.filter((a) => a.pass).length;
  const errored = attempts.length - scored.length;
  const lines = [
    `# ${model}: ${passed}/${scored.length} passed (${pct(passed, scored.length)})${errored ? `, ${errored} errored (not scored)` : ""}`,
    "",
    `${new Date().toISOString().slice(0, 16).replace("T", " ")} · ${repeat} run${repeat === 1 ? "" : "s"} per task · ${host}`,
    "",
    "| Task | Tests | Passed | Avg time | Avg tool calls | Avg tokens (in/out) |",
    "|---|---|---|---|---|---|",
  ];
  for (const t of tasks) {
    const a = attempts.filter((x) => x.task === t);
    const avg = (f: (x: Attempt) => number) => Math.round(a.reduce((s, x) => s + f(x), 0) / a.length);
    const s = a.filter((x) => !x.error);
    const err = a.length - s.length;
    lines.push(`| ${t} | ${a[0].skill} | ${s.filter((x) => x.pass).length}/${s.length}${err ? ` (+${err} errored)` : ""} | ${avg((x) => x.seconds)} s | ${avg((x) => x.toolCalls)} | ${avg((x) => x.tokensIn)}/${avg((x) => x.tokensOut)} |`);
  }
  const failed = attempts.filter((a) => !a.pass);
  if (failed.length) {
    lines.push("", "## What went wrong", "");
    for (const a of failed) {
      lines.push(`### ${a.task}${a.error ? " (errored)" : ""}`, "");
      if (a.error) lines.push(`- **error:** ${a.error}`);
      for (const c of a.checks.filter((c) => !c.ok)) lines.push(`- **${c.name}**${c.detail ? `: ${c.detail.replace(/\n/g, " ⏎ ").slice(0, 500)}` : ""}`);
      lines.push(`- reply: ${a.reply.replace(/\n/g, " ").slice(0, 300) || "(none)"}`, "");
    }
  }
  return lines.join("\n") + "\n";
}

describe.skipIf(!on)("the benchmark", () => {
  for (const model of models) {
    it(model, async () => {
      const tasks = loadTasks(only);
      const attempts: Attempt[] = [];
      for (const task of tasks) {
        for (let n = 1; n <= repeat; n++) {
          process.stdout.write(`\n== ${model} · ${task.id} (${n}/${repeat}) — ${task.skill}\n`);
          const dir = scratchRepo(task);
          let error: string | undefined;
          let items: Awaited<ReturnType<typeof runTask>>["items"] = [];
          let usage = { input: 0, output: 0 } as { input: number; output: number };
          const t0 = Date.now();
          try {
            const r = await runTask(dir, task.prompt, { host, model, maxToolCalls: 30, think, check: "off", tests: task.tests ? task.tests.replaceAll("{python}", PYTHON) : "off", onItem: (i) => process.stdout.write(itemLine(i) + "\n") });
            items = r.items;
            usage = r.usage;
            const last = items[items.length - 1];
            if (last?.kind === "error") error = last.text;
          } catch (e) {
            error = String(e instanceof Error ? e.message : e);
          }
          const reply = finalReply(items);
          const g = await grade(task, dir, reply);
          const a: Attempt = {
            task: task.id,
            skill: task.skill,
            model,
            pass: !error && g.pass,
            checks: g.checks,
            seconds: Math.round((Date.now() - t0) / 1000),
            toolCalls: items.filter((i) => i.kind === "tool").length,
            tokensIn: usage.input,
            tokensOut: usage.output,
            error,
            reply,
            tools: items.flatMap((i) => (i.kind === "tool" ? [{ name: i.name, args: i.args, status: i.status, ...(i.result ? { result: i.result.slice(0, 300) } : {}) }] : [])),
            ...(keep ? { dir } : {}),
          };
          attempts.push(a);
          process.stdout.write(`   ${a.error ? "ERROR" : a.pass ? "PASS" : "FAIL"}  ${a.checks.map((c) => `${c.ok ? "✓" : "✗"} ${c.name}`).join("  ")}${error ? `  error: ${error}` : ""}\n`);
          if (!keep) removeRepo(dir);
          // An unreachable model fails every task the same way: stop early.
          if (error && /HTTP 5\d\d|ECONNREFUSED|fetch failed|couldn't reach/i.test(error)) throw new Error(`the model isn't usable: ${error}`);
        }
      }
      const out = path.join(__dirname, "results");
      fs.mkdirSync(out, { recursive: true });
      const name = `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}-${model.replace(/[^A-Za-z0-9.-]+/g, "_")}`;
      fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify({ model, host, repeat, attempts }, null, 1));
      const md = report(model, attempts);
      fs.writeFileSync(path.join(out, `${name}.md`), md);
      process.stdout.write(`\n${md}\nSaved: tools/bench/results/${name}.md\n`);
    });
  }
});
