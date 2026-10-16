// "Write the message" in Source Control: Claude (claude -p, the quick model,
// your subscription) reads the diff about to be committed and writes a commit
// message in the style of the project's recent ones. The text streams into
// the message box; you edit it and commit as usual.
//
// The prompt and the clean-up are pure (scm/commitMessage.test.ts).

import { invoke } from "@tauri-apps/api/core";
import { ask, type QuickRun } from "../claude/cli";
import { StreamParser } from "../claude/stream";

export interface CommitContext {
  diff: string;
  newFiles: string[];
  recent: string[];
  truncated: boolean;
}

export function commitMessagePrompt(ctx: CommitContext): string {
  const lines = [
    `Write a git commit message for the change below.`,
    ``,
    `- First line: what the change does, in the imperative ("Add …", "Fix …"), under 72 characters, no full stop.`,
    `- Then, only if it helps, a blank line and a short body: why, or what a reviewer should know. Plain sentences or a few "-" bullets.`,
    `- Describe the change itself; don't list every file.`,
    `- Reply with the message only: no preamble, no quotes, no code fences.`,
  ];
  if (ctx.recent.length) {
    lines.push(``, `Match the style of this project's recent commit subjects:`, ...ctx.recent.map((s) => `- ${s}`));
  }
  if (ctx.newFiles.length) {
    lines.push(``, `New files (not in the diff below; read them if their content matters): ${ctx.newFiles.slice(0, 40).join(", ")}${ctx.newFiles.length > 40 ? ", …" : ""}`);
  }
  lines.push(``, "```diff", ctx.diff.trimEnd() || "(no changes to tracked files)", "```");
  if (ctx.truncated) lines.push(`(The diff was cut short; read the changed files if you need the rest.)`);
  return lines.join("\n");
}

/** What the model wrote, minus wrappers it sometimes adds anyway. */
export function cleanMessage(text: string): string {
  let t = text.trim();
  t = t.replace(/^(here(?:'s| is) (?:the|a|your) commit message:?|commit message:)\s*/i, "");
  const fence = t.match(/^```[a-z]*\n([\s\S]*?)\n?```$/);
  if (fence) t = fence[1].trim();
  if (/^".*"$/s.test(t) && !t.slice(1, -1).includes('"')) t = t.slice(1, -1);
  return t.trim();
}

/** Streams a message for the staged changes (or all of them) in `top`. Resolves when it's done. */
export async function writeCommitMessage(
  top: string,
  staged: boolean,
  onText: (text: string) => void,
): Promise<{ run: QuickRun; done: Promise<string> }> {
  const ctx = await invoke<CommitContext>("scm_commit_context", { top, staged });
  if (!ctx.diff.trim() && !ctx.newFiles.length) throw new Error("There's nothing to commit.");
  const parser = new StreamParser();
  let finish!: (text: string) => void;
  let fail!: (e: Error) => void;
  const done = new Promise<string>((res, rej) => ((finish = res), (fail = rej)));
  const run = await ask(
    commitMessagePrompt(ctx),
    (line) => {
      if (parser.push(line) && parser.state.text) onText(cleanMessage(parser.state.text));
    },
    (code, stderr) => {
      parser.finish(code, stderr);
      if (parser.state.error) fail(new Error(parser.state.error));
      else finish(cleanMessage(parser.state.text));
    },
  );
  return { run, done };
}
