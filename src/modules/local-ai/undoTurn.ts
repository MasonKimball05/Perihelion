// "Undo its changes" on a message in the Local AI panel: puts back every file
// the local model changed for that message, from Local History (its edits
// are tagged with the message: state.ts, localAiTag).

import { listHistory } from "../../history";
import { undoPlan } from "../history/plan";
import { applyUndo } from "../history/restore";
import { localAiTag } from "./state";

export async function undoTurn(turn: number, text: string) {
  const tag = localAiTag(turn);
  const entries = await listHistory();
  const title = text.replace(/\s+/g, " ").trim();
  await applyUndo(
    undoPlan(entries, (e) => e.tag === tag),
    `the local model's changes for "${title.length > 50 ? title.slice(0, 49) + "…" : title}"`,
  );
}
