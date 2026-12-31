// Asks for the new version: Claude (its CLI and your login, tools that only
// read) or the local model. Neither can touch the file.

import { getState } from "../../store";
import { ask as askClaude, claudeSettings } from "../claude/cli";
import { StreamParser } from "../claude/stream";
import { localAiSettings, ollamaChat } from "../local-ai/client";
import { editPrompt, type Request } from "./proposal";

export type Who = "claude" | "local";

/** Which of them there are: a module that's turned off isn't one. */
export function available(): Who[] {
  const off = new Set(getState().settings.disabledModules);
  return [...(off.has("claude") ? [] : ["claude" as const]), ...(off.has("local-ai") ? [] : ["local" as const])];
}

export interface Asked {
  /** The whole answer. Never settles once cancelled. */
  answer: Promise<string>;
  cancel: () => void;
}

export function askFor(who: Who, request: Request, around: { before: string; after: string }, onStatus: (s: string) => void): Asked {
  let cancel = () => {};
  let cancelled = false;
  const answer = new Promise<string>((resolve, reject) => {
    if (who === "local") {
      const { model, contextLength } = localAiSettings();
      let text = "";
      const run = ollamaChat(
        { model, messages: [{ role: "user", content: editPrompt(request, around) }], ...(contextLength ? { options: { num_ctx: contextLength } } : {}) },
        (c) => {
          text += c.message?.content ?? "";
          onStatus(text ? "Writing…" : c.message?.thinking ? "Thinking…" : "Working…");
        },
      );
      cancel = run.cancel;
      run.done.then(() => !cancelled && resolve(text), reject);
      return;
    }
    const parser = new StreamParser();
    askClaude(
      editPrompt(request),
      (line) => parser.push(line) && onStatus(parser.state.status ?? (parser.state.text ? "Writing…" : "Working…")),
      (code, stderr) => {
        parser.finish(code, stderr);
        if (parser.state.error) reject(new Error(parser.state.error));
        else resolve(parser.state.text);
      },
      { model: claudeSettings().editModel || "sonnet" },
    ).then((run) => {
      cancel = run.cancel;
      if (cancelled) run.cancel();
    }, reject);
  });
  return { answer, cancel: () => ((cancelled = true), cancel()) };
}
