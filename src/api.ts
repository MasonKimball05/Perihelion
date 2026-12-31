// Typed wrappers around the Rust commands in src-tauri/src/lib.rs.
// `invoke("name", {args})` crosses into Rust; the argument names must match
// the Rust parameter names (Tauri converts camelCase → snake_case for you).

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { WorkspaceGit } from "./store";
import { isWindows } from "./platform";
import * as remote from "./remote";
import { isRemote } from "./remote";

export interface Entry {
  name: string;
  path: string;
  isDir: boolean;
}
export interface OpenedFile {
  text: string;
  readOnly: boolean;
  note: string | null;
  /** What it's written in when that isn't UTF-8 ("Windows-1252"). Saving keeps it. */
  encoding?: string | null;
}
export interface SearchHit {
  path: string;
  line: number;
  start: number;
  end: number;
  text: string;
}
export interface Paths {
  home: string;
  configDir: string;
  reposRoot: string;
  initialFolder: string | null;
  initialFile: string | null;
  initialLine: number | null;
  initialCol: number | null;
  commands: string[];
}

// File calls on homebase://… paths (a folder on another machine) go to its
// Homebase instead of the local disk: see remote.ts.
export const listDir = (path: string) => (isRemote(path) ? remote.remoteListDir(path) : invoke<Entry[]>("list_dir", { path }));
export const readFile = (path: string): Promise<OpenedFile> => (isRemote(path) ? remote.remoteReadFile(path) : invoke<OpenedFile>("read_file", { path }));
/** Saves a file in the encoding it already has, or as UTF-8 if `utf8`. */
export const writeFile = (path: string, text: string, utf8 = false) =>
  isRemote(path) ? remote.remoteWriteFile(path, text) : invoke<void>("write_file", { path, text, utf8 });
export const createPath = (path: string, dir: boolean) => (isRemote(path) ? remote.remoteCreate(path, dir) : invoke<void>("create_path", { path, dir }));
export const renamePath = (from: string, to: string) =>
  isRemote(from) || isRemote(to) ? remote.remoteRename(from, to) : invoke<void>("rename_path", { from, to });
/** Copies a file or folder (on this computer). Fails if `to` exists. */
export const copyPath = (from: string, to: string) => invoke<void>("copy_path", { from, to });
export const trashPath = (path: string) => (isRemote(path) ? remote.remoteTrash(path) : invoke<void>("trash_path", { path }));
export const listFiles = (root: string) => (isRemote(root) ? remote.remoteListFiles(root) : invoke<string[]>("list_files", { root }));
/** Where a path really points (symlinks resolved), also for a file that doesn't exist yet. Remote paths stay as they are (Homebase keeps them inside the project). */
export const realPath = (path: string) => (isRemote(path) ? Promise.resolve(path) : invoke<string>("real_path", { path }));
/** Which files to search: patterns like .gitignore's, separated by commas. Both empty: all of them. */
export interface FileFilter {
  include: string;
  exclude: string;
}
/** The first match on each line; every match with `everyMatch`. The filter is for folders on this computer. */
export const search = (root: string, query: string, regex: boolean, caseSensitive: boolean, { everyMatch = false, files }: { everyMatch?: boolean; files?: FileFilter } = {}) =>
  isRemote(root)
    ? remote.remoteSearch(root, query, regex, caseSensitive)
    : invoke<{ hits: SearchHit[]; truncated: boolean }>("search", { root, query, regex, caseSensitive, everyMatch, files });
/** What a path on this computer is, or null when nothing's there. */
/** What happened to each of these paths, as language servers count it: 1 created, 2 changed, 3 deleted. */
export const changeKinds = (paths: string[]) => invoke<number[]>("change_kinds", { paths });
export const pathKind = (path: string) => invoke<"folder" | "file" | null>("path_kind", { path });
export const paths = () => invoke<Paths>("paths");
/** Opens another Perihelion window (on a folder, or on the welcome screen). */
export const openWindow = (folder: string | null = null) => invoke<void>("open_window", { folder });
export const sessionReset = () => invoke<void>("session_reset");
export const workspaceGit = (root: string) =>
  isRemote(root) ? Promise.resolve<WorkspaceGit>({ top: null, branch: null, changes: {} }) : invoke<WorkspaceGit>("workspace_git", { root });
/** Watches the workspace for this window (replacing its previous folder); changes arrive as `fs-changed`. */
export const watchStop = () => invoke<void>("watch_stop");
export const watchStart = (root: string) =>
  // Nothing to watch here for a remote folder (stop the previous folder's watcher).
  isRemote(root) ? invoke<void>("watch_stop") : invoke<void>("watch_start", { root });
/** A folder's saved session (tabs, layout, terminals) as JSON, or null if there's none yet. */
export const sessionLoad = (folder: string) => invoke<string | null>("session_load", { folder });
export const sessionSave = (folder: string, data: string) => invoke<void>("session_save", { folder, data });
export const localAiLoad = (folder: string) => invoke<string | null>("local_ai_load", { folder });
export const localAiSave = (folder: string, data: string) => invoke<void>("local_ai_save", { folder, data });

export const pty = {
  open: async (cwd: string, cols: number, rows: number, env?: Record<string, string>, shell = "", marks = false) => {
    // A remote folder: a shell here (in your home folder) that ssh's into it.
    if (!isRemote(cwd)) return invoke<number>("pty_open", { cwd, cols, rows, env, shell, marks });
    const ssh = await remote.sshTerminal(cwd);
    const id = await invoke<number>("pty_open", { cwd: (await paths()).home, cols, rows, env });
    await invoke<void>("pty_write", { id, data: ssh + "\r" });
    return id;
  },
  write: (id: number, data: string) => invoke<void>("pty_write", { id, data }),
  /** Says how much of the output has been drawn (src-tauri/src/flow.rs). */
  drawn: (id: number, n: number) => invoke<void>("pty_drawn", { id, n }),
  resize: (id: number, cols: number, rows: number) => invoke<void>("pty_resize", { id, cols, rows }),
  close: (id: number) => invoke<void>("pty_close", { id }),
  /** The shell's current folder (after any `cd`), or null if it has exited. */
  cwd: (id: number) => invoke<string | null>("pty_cwd", { id }),
};

export const lsp = {
  start: (command: string, args: string[], cwd: string) => invoke<number>("lsp_start", { command, args, cwd }),
  send: (id: number, message: string) => invoke<void>("lsp_send", { id, message }),
  stop: (id: number) => invoke<void>("lsp_stop", { id }),
};

/** Events Rust pushes to us. Each listener filters by the id it cares about. */
export const on = {
  ptyData: (f: (p: { id: number; data: string }) => void): Promise<UnlistenFn> => listen("pty-data", (e) => f(e.payload as never)),
  ptyExit: (f: (id: number) => void): Promise<UnlistenFn> => listen("pty-exit", (e) => f(e.payload as number)),
  lspMessage: (f: (p: { id: number; message: string }) => void): Promise<UnlistenFn> =>
    listen("lsp-message", (e) => f(e.payload as never)),
  lspLog: (f: (p: { id: number; message: string }) => void): Promise<UnlistenFn> => listen("lsp-log", (e) => f(e.payload as never)),
  lspExit: (f: (id: number) => void): Promise<UnlistenFn> => listen("lsp-exit", (e) => f(e.payload as number)),
};

// Path helpers. Paths in the UI always use "/", Windows ones too
// (src-tauri/src/platform.rs converts them); on Windows basename also accepts "\\".
export const basename = (p: string) => {
  const t = p.replace(isWindows ? /[\\/]+$/ : /\/+$/, "");
  return t.slice(Math.max(t.lastIndexOf("/"), isWindows ? t.lastIndexOf("\\") : -1) + 1);
};
export const dirname = (p: string) => p.slice(0, p.replace(/\/+$/, "").lastIndexOf("/")) || "/";
/** An absolute path on this computer: "/Users/me/a.ts", or "C:/a.ts" on Windows. */
export const isLocalPath = (p: string) => /^(\/|[A-Za-z]:[\\/])/.test(p);
export const joinPath = (a: string, b: string) => (a.endsWith("/") ? a + b : `${a}/${b}`);
export function relativePath(root: string | null, p: string) {
  return root && p.startsWith(root + "/") ? p.slice(root.length + 1) : p;
}
