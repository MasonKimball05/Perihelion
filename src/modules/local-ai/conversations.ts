// Several conversations per project folder: the one you're in, and earlier
// ones you can go back to (the panel's history button). All of a folder's
// conversations live in one file, ~/.perihelion/local-ai/<folder>.json; this file
// is its format and the pure operations on it (local-ai.test.ts). state.ts
// does the reading and writing.

import type { Item, SavedConversation } from "./agent";

export interface StoredConversation {
  id: string;
  title: string;
  updatedAt: number;
  data: SavedConversation;
}

export interface ConversationStore {
  version: 2;
  /** The one that was open. */
  current: string | null;
  /** Newest first. */
  conversations: StoredConversation[];
}

/** Older ones beyond this are dropped (oldest first). */
export const MAX_CONVERSATIONS = 30;

export const emptyStore = (): ConversationStore => ({ version: 2, current: null, conversations: [] });

/** Reads the file: this format, or the older single conversation (version 1). */
export function parseStore(text: string | null): ConversationStore {
  if (!text) return emptyStore();
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return emptyStore();
  }
  const o = v as Partial<ConversationStore> & Partial<SavedConversation>;
  if (o.version === 2 && Array.isArray(o.conversations)) {
    return { version: 2, current: typeof o.current === "string" ? o.current : null, conversations: o.conversations.filter((c) => c && typeof c.id === "string" && c.data) };
  }
  if (o.version === 1 && Array.isArray(o.items)) {
    const data = o as SavedConversation;
    if (!data.items.length) return emptyStore();
    const id = newId();
    return { version: 2, current: id, conversations: [{ id, title: titleOf(data.items), updatedAt: data.savedAt ?? Date.now(), data }] };
  }
  return emptyStore();
}

/** Puts a conversation in (replacing its older copy), newest first, at most MAX_CONVERSATIONS. */
export function upsert(store: ConversationStore, entry: StoredConversation): ConversationStore {
  const rest = store.conversations.filter((c) => c.id !== entry.id);
  return { ...store, current: entry.id, conversations: [entry, ...rest].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_CONVERSATIONS) };
}

export function remove(store: ConversationStore, id: string): ConversationStore {
  return { ...store, current: store.current === id ? null : store.current, conversations: store.conversations.filter((c) => c.id !== id) };
}

/** The first thing you asked, on one line. */
export function titleOf(items: Item[]): string {
  const first = items.find((i): i is Extract<Item, { kind: "user" }> => i.kind === "user");
  const t = (first?.text ?? "Conversation").replace(/\s+/g, " ").trim();
  return t.length > 60 ? t.slice(0, 59) + "…" : t;
}

export const newId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
