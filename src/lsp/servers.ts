// Which language servers run for which languages.
//
// Two sources, merged here:
//   1. settings.languageServers: your own entries (and the bundled pyright).
//      `"name": null` switches one off, including a catalog server.
//   2. The language-server catalog (src-tauri/src/language_servers.rs):
//      servers installed from Open VSX extensions, or found on this Mac.
//
// A language can have several servers (Python: basedpyright for types plus
// Ruff for linting). This file is pure so it can be unit-tested; the catalog
// itself is fetched from Rust by catalog.ts.

import type { LanguageServer } from "../settings";

/** A catalog entry as Rust describes it (see ServerInfo in language_servers.rs). */
export interface CatalogEntry {
  id: string;
  label: string;
  description: string;
  languages: string[];
  source: "openvsx" | "system";
  extension: string | null;
  installCommand: string | null;
  installedVersion: string | null;
  available: boolean;
  problem: string | null;
  command: string | null;
  args: string[];
  initializationOptions: unknown;
  settings: unknown;
  replaces: string[];
  experimental: boolean;
  /** Only for files with one of these in a parent folder (sourcekit-lsp: Package.swift). */
  rootMarkers: string[];
}

export interface ServerConfig {
  /** Unique: the settings key or the catalog id. */
  name: string;
  label: string;
  command: string;
  args: string[];
  languages: string[];
  initializationOptions?: unknown;
  /** Answers to the server's `workspace/configuration` requests, by section. */
  settings?: unknown;
  /** Only open files with one of these in a parent folder (up to the workspace root). */
  rootMarkers?: string[];
}

/** Before servers declared their languages, a settings key *was* the language. */
const LEGACY_LANGUAGES: Record<string, string[]> = {
  typescript: ["typescript", "typescriptreact", "javascript", "javascriptreact"],
};

export function effectiveServers(fromSettings: Record<string, LanguageServer | null>, catalog: CatalogEntry[]): ServerConfig[] {
  const out: ServerConfig[] = [];
  const fromCatalog = catalog.filter((c) => c.available && c.command && !(c.id in fromSettings));
  const replaced = new Set(fromCatalog.flatMap((c) => c.replaces));
  for (const [name, cfg] of Object.entries(fromSettings)) {
    if (!cfg || replaced.has(name)) continue;
    out.push({
      name,
      label: name,
      command: cfg.command,
      args: cfg.args ?? [],
      languages: cfg.languages ?? LEGACY_LANGUAGES[name] ?? [name],
      initializationOptions: cfg.initializationOptions,
      settings: cfg.settings,
    });
  }
  for (const c of fromCatalog) {
    out.push({
      name: c.id,
      label: c.label,
      command: c.command!,
      args: c.args,
      languages: c.languages,
      initializationOptions: c.initializationOptions ?? undefined,
      settings: c.settings ?? undefined,
      ...(c.rootMarkers?.length ? { rootMarkers: c.rootMarkers } : {}),
    });
  }
  return out;
}

export function serversFor(all: ServerConfig[], languageId: string): ServerConfig[] {
  return all.filter((s) => s.languages.includes(languageId));
}

/** The value at a dotted section ("python.analysis") of a settings object. */
export function section(settings: unknown, name: string | undefined): unknown {
  if (!name) return settings ?? {};
  let v: unknown = settings;
  for (const part of name.split(".")) {
    if (typeof v !== "object" || v === null || !(part in v)) return {};
    v = (v as Record<string, unknown>)[part];
  }
  return v ?? {};
}

/**
 * Whether `file` has one of `markers` in its folder or a parent, stopping at
 * `root` (the open workspace). `names(dir)` lists a folder's entries.
 */
export async function hasRootMarker(file: string, root: string, markers: string[], names: (dir: string) => Promise<string[]>): Promise<boolean> {
  const top = root.replace(/\/+$/, "");
  for (let dir = file.slice(0, file.lastIndexOf("/")); dir.length >= top.length && dir.startsWith(top); dir = dir.slice(0, dir.lastIndexOf("/"))) {
    const here = await names(dir).catch(() => [] as string[]);
    if (markers.some((m) => here.includes(m))) return true;
    if (dir === top || !dir.includes("/")) break;
  }
  return false;
}
