// Hands a local-model answer to the Claude panel (handoff.ts builds the text).
// It's typed into Claude's input without pressing Enter: you say what you
// want, then send it.

import { toast } from "../../store";
import { showClaude } from "../claude/panel";
import { send } from "../claude/session";
import { handoffPrompt } from "./handoff";
import { conversation } from "./state";

export async function askClaude(itemId?: number) {
  const text = handoffPrompt(conversation.items, itemId);
  if (!text) return toast("The local model hasn't answered anything yet.");
  showClaude();
  try {
    await send(text, false);
  } catch (e) {
    toast(`Couldn't start Claude: ${e instanceof Error ? e.message : e}`, "error");
  }
}
