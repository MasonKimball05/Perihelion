// The language-server catalog, fetched from Rust (language_servers.rs), plus
// install/remove. Changing it (here or in another window) re-wires the
// servers of every open file through lspManager.refresh().

import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import { leanServers } from "../lowMemory";
import { getState } from "../store";
import { effectiveServers, type CatalogEntry, type ServerConfig } from "./servers";

let catalog: CatalogEntry[] = [];
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => (listeners.add(f), () => listeners.delete(f));
export const useCatalog = () => useSyncExternalStore(subscribe, () => catalog);
export const getCatalog = () => catalog;
export function onCatalogChange(f: () => void) {
  return subscribe(f);
}

export async function loadCatalog() {
  catalog = await invoke<CatalogEntry[]>("lang_catalog");
  listeners.forEach((f) => f());
}

let listening = false;
/** Loads the catalog and keeps it in sync with installs in other windows. */
export async function initCatalog() {
  if (!listening) {
    listening = true;
    listen("language-servers-changed", () => loadCatalog().catch(console.error));
  }
  await loadCatalog().catch((e) => console.error("Couldn't load the language-server catalog", e));
}

/** Every server there is, from settings and the catalog. */
export const allServers = (): ServerConfig[] => effectiveServers(getState().settings.languageServers, catalog);

/** The ones that should run right now. */
export function currentServers(): ServerConfig[] {
  const { lowMemory, languageServers } = getState().settings;
  return lowMemory ? leanServers(allServers(), (name) => name in languageServers) : allServers();
}

export async function installServer(id: string) {
  await invoke("lang_install", { id });
  await loadCatalog();
  await emit("language-servers-changed");
}

export async function removeServer(entry: CatalogEntry) {
  if (!entry.extension) return;
  await invoke("ext_uninstall", { id: entry.extension });
  await loadCatalog();
  await emit("language-servers-changed");
}
