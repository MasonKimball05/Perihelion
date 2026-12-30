// Installed extensions: talks to src-tauri/src/extensions.rs and turns each
// installed theme file into a Perihelion theme (via convert.ts).

import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import { THEMES, setExtensionThemes, type Theme } from "../../themes";
import { update } from "../../store";
import { convertVsTheme, loadVsTheme, uniqueName } from "./convert";
import { setExtensionSnippets } from "../../snippets/store";

export interface SearchResult {
  namespace: string;
  name: string;
  displayName: string;
  description: string;
  version: string;
  downloadCount: number;
}

export interface Manifest {
  id: string;
  publisher: string;
  name: string;
  displayName: string;
  description: string;
  version: string;
  /** "universal", or the platform of a build that ships binaries ("darwin-arm64"). */
  targetPlatform: string;
  /** Colour themes it contributes; empty for extensions installed for something else. */
  themes: { label: string; uiTheme: string; path: string }[];
  /** Snippet files it contributes (src/snippets/). */
  snippets?: { language?: string; path: string }[];
  files: string[];
}

interface Installed extends Manifest {
  contents: Record<string, string>;
}

export interface InstalledExtension extends Manifest {
  /** The Perihelion names of the themes that converted. */
  themeNames: string[];
  /** Themes that couldn't be read, with why. */
  problems: string[];
}

export const search = (query: string, category: "Themes" | "Snippets" = "Themes") => invoke<SearchResult[]>("ext_search", { query, category });

// A tiny store for the sidebar to subscribe to.
let installed: InstalledExtension[] = [];
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => (listeners.add(f), () => listeners.delete(f));
export const useInstalled = () => useSyncExternalStore(subscribe, () => installed);

/** Converts every installed theme. Exported for tests; no I/O. */
export function buildThemes(list: Installed[]): { themes: Theme[]; extensions: InstalledExtension[] } {
  const taken = new Set(THEMES.map((t) => t.name));
  const themes: Theme[] = [];
  const extensions = list.map((ext) => {
    const out: InstalledExtension = { ...ext, themeNames: [], problems: [] };
    for (const entry of ext.themes) {
      try {
        const vs = loadVsTheme(entry.path, (p) => ext.contents[p]);
        const name = uniqueName(entry.label, ext.displayName, taken);
        taken.add(name);
        themes.push(convertVsTheme(vs, { name, family: ext.displayName, uiTheme: entry.uiTheme }));
        out.themeNames.push(name);
      } catch (e) {
        out.problems.push(`${entry.label}: ${e instanceof Error ? e.message : e}`);
      }
    }
    return out;
  });
  return { themes, extensions };
}

/** Reads ~/.perihelion/extensions and registers their themes. */
export async function loadInstalled() {
  const list = await invoke<Installed[]>("ext_list");
  const { themes, extensions } = buildThemes(list);
  setExtensionThemes(themes);
  setExtensionSnippets(list);
  installed = extensions;
  for (const f of listeners) f();
  // Repaint: the theme in settings may be one that just appeared (or went).
  update((s) => ({ settings: { ...s.settings } }));
}

/** Tells every window (this one included) to reload its extensions. */
const changed = () => emit("extensions-changed");

export async function install(r: SearchResult): Promise<InstalledExtension | undefined> {
  const m = await invoke<Manifest>("ext_install", { namespace: r.namespace, name: r.name });
  await loadInstalled();
  await changed();
  return installed.find((e) => e.id === m.id);
}

export async function uninstall(id: string) {
  await invoke<void>("ext_uninstall", { id });
  await loadInstalled();
  await changed();
}
