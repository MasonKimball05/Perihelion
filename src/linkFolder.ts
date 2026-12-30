// Which folder a perihelion:// link opens when no window has it yet (pure; linkFolder.test.ts).

import type { ErrorList } from "./errorList";

/** What Rust hands over for a perihelion:// link (src-tauri/src/links.rs). */
export interface Link {
  path: string;
  isDir: boolean;
  /** The folder itself, or a file's repo (else the folder it's in). */
  folder: string;
  line: number | null;
  col: number | null;
  /** Places to list (perihelion://errors). `path` is then only what the open folder should hold. */
  errors: ErrorList | null;
  /** Why it can't be opened. */
  error: string | null;
}

/** A folder you've had open: as you opened it, and where it really is (symlinks resolved). */
export interface KnownFolder {
  shown: string;
  real: string;
}

const within = (folder: string, path: string) => path === folder || path.startsWith(folder.endsWith("/") ? folder : folder + "/");

/**
 * A folder you've had open before, if one fits: for a file, the closest one
 * around it; for a folder, that same folder. Otherwise the link's own choice,
 * with `known` false so Perihelion asks first. `path` is spelled to match `folder`.
 */
export function folderForLink(link: Link, before: KnownFolder[]): { folder: string; path: string; known: boolean } {
  const fits = before
    .filter((f) => (link.isDir ? f.real === link.path : within(f.real, link.path)))
    .sort((a, b) => b.real.length - a.real.length)[0];
  if (!fits) return { folder: link.folder, path: link.path, known: false };
  const rest = link.path.slice(fits.real.length).replace(/^\/+/, "");
  return { folder: fits.shown, path: rest ? `${fits.shown.replace(/\/+$/, "")}/${rest}` : fits.shown, known: true };
}
