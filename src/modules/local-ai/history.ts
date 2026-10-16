// The panel's history button: earlier conversations in this folder, newest
// first, to go back to (or delete). The list itself is conversations.ts.

import { pick } from "../../ui/Palette";
import { toast } from "../../store";
import { conversationHistory, deleteConversation, newConversation, openConversation } from "./state";

function ago(t: number): string {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

const messages = (n: number) => `${n} message${n === 1 ? "" : "s"}`;

/** Pick an earlier conversation to go back to. */
export function showHistory() {
  const { current, list } = conversationHistory();
  if (!list.length) return toast("No earlier conversations in this folder yet.");
  pick(
    "Local AI conversations in this folder",
    [
      { label: "New conversation", detail: "start fresh; this one stays here", run: () => newConversation() },
      ...list.map((c) => ({
        label: c.title,
        detail: [c.id === current ? "open now" : "", ago(c.updatedAt), messages(c.data.items.filter((i) => i.kind === "user").length)].filter(Boolean).join(" · "),
        run: () => openConversation(c.id),
      })),
    ],
    { selected: 1 },
  );
}

/** Pick one to delete. */
export function deleteFromHistory() {
  const { list } = conversationHistory();
  if (!list.length) return toast("No conversations to delete.");
  pick(
    "Delete which conversation?",
    list.map((c) => ({ label: c.title, detail: ago(c.updatedAt), run: () => (deleteConversation(c.id), toast(`Deleted "${c.title}".`)) })),
  );
}
