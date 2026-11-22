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
 * `root` (the open workspace). `names(dir)` lists a folder's entries. When
 * `owns` is given, a marker only counts if it says the file belongs to it
 * (a Package.swift whose targets include the file); otherwise the search
 * carries on upward.
 */
export async function hasRootMarker(
  file: string,
  root: string,
  markers: string[],
  names: (dir: string) => Promise<string[]>,
  owns?: (marker: string, dir: string) => Promise<boolean>,
): Promise<boolean> {
  const top = root.replace(/\/+$/, "");
  for (let dir = file.slice(0, file.lastIndexOf("/")); dir.length >= top.length && dir.startsWith(top); dir = dir.slice(0, dir.lastIndexOf("/"))) {
    const here = await names(dir).catch(() => [] as string[]);
    for (const m of markers) {
      if (here.includes(m) && (!owns || (await owns(m, dir).catch(() => false)))) return true;
    }
    if (dir === top || !dir.includes("/")) break;
  }
  return false;
}

/**
 * Whether a Swift package's manifest covers `rel` (the file's path inside the
 * package). SwiftPM puts a target's files in Sources/<name> or Tests/<name>
 * unless the target sets `path:`. A Swift app built by an Xcode project often
 * sits next to a Package.swift that only holds its libraries (Wort's
 * Sources/WortApp); sourcekit-lsp can't type-check those files, and answers
 * every hover with "_". Reads the manifest's text, never runs it.
 */
export function swiftPackageOwns(rel: string, manifest: string): boolean {
  if (rel === "Package.swift") return true;
  const code = manifest.replace(/\/\/.*$/gm, "");
  const names = [...code.matchAll(/\.(?:executableTarget|target|testTarget|macro|plugin|systemLibrary)\(\s*name:\s*"([^"]+)"/g)].map((m) => m[1]);
  const paths = [...code.matchAll(/\bpath:\s*"([^"]+)"/g)].map((m) => m[1].replace(/\/+$/, ""));
  return names.some((n) => ["Sources", "Tests", "Plugins"].some((d) => rel.startsWith(`${d}/${n}/`))) || paths.some((p) => rel.startsWith(`${p}/`));
}
