// Search by meaning, the TypeScript side: the Search view's "Meaning" mode
// and the local model's search_code tool both call these. The index and the
// search are in src-tauri/src/semantic.rs; the embedding model runs in Ollama
// on the Local AI host (Settings → Local AI → Search by meaning).

import { withoutSmallModels } from "../../lowMemory";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getState } from "../../store";
import { isRemote } from "../../remote";
import { localAiSettings } from "./client";

export const DEFAULT_EMBED_MODEL = "nomic-embed-text";

export interface MeaningHit {
  path: string;
  start: number;
  end: number;
  /** Cosine similarity, about 0.3 (loosely related) to 0.8 (very close). */
  score: number;
  text: string;
}

export interface IndexStatus {
  files: number;
  chunks: number;
  model: string;
  updated: number;
  indexing: boolean;
}

/** The embedding model, or null when search by meaning is off. */
export function embedModel(): string | null {
  if (withoutSmallModels(getState().settings)) return null;
  const m = (getState().settings.localAi as { embedModel?: string } | undefined)?.embedModel;
  const model = (m === undefined ? DEFAULT_EMBED_MODEL : m).trim();
  return model && model.toLowerCase() !== "off" ? model : null;
}

function args() {
  const root = getState().root;
  const model = embedModel();
  if (!root) throw new Error("Open a folder first.");
  if (isRemote(root)) throw new Error("Search by meaning works on folders on this machine, not remote ones.");
  if (withoutSmallModels(getState().settings)) throw new Error("Search by meaning is off in low memory mode (Settings → Editor → Low memory mode).");
  if (!model) throw new Error("Search by meaning is off (Settings → Local AI → Search by meaning).");
  return { root, host: localAiSettings().host, model };
}

/** Catches the index up (embedding new and changed files), then searches. */
export async function searchByMeaning(query: string, k = 8): Promise<MeaningHit[]> {
  try {
    return await invoke<MeaningHit[]>("semantic_search", { ...args(), query, k });
  } catch (e) {
    throw new Error(explain(String(e instanceof Error ? e.message : e)));
  }
}

export async function indexNow(): Promise<void> {
  try {
    await invoke("semantic_index", args());
  } catch (e) {
    throw new Error(explain(String(e instanceof Error ? e.message : e)));
  }
}

export const indexStatus = () => {
  const root = getState().root;
  return root ? invoke<IndexStatus>("semantic_status", { root }) : Promise.resolve(null);
};

/** Indexing progress for the open folder. */
export function onIndexProgress(f: (done: number, total: number) => void): () => void {
  let off: (() => void) | null = null;
  let cancelled = false;
  void listen<{ root: string; done: number; total: number }>("semantic-progress", (e) => {
    if (e.payload.root === getState().root) f(e.payload.done, e.payload.total);
  }).then((u) => (cancelled ? u() : (off = u)));
  return () => {
    cancelled = true;
    off?.();
  };
}

/** Ollama's errors, in terms of what to do. */
export function explain(msg: string): string {
  const model = embedModel() ?? DEFAULT_EMBED_MODEL;
  if (/405|method not allowed/i.test(msg)) return "Search by meaning needs a newer homebase on the PC (it has to pass /api/embed through). Update it and try again.";
  if (/not found|pull/i.test(msg) && /model/i.test(msg)) return `The embedding model isn't in Ollama yet. On the machine running Ollama: ollama pull ${model}`;
  return msg;
}
