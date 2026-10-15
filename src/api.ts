// Typed wrappers around the Rust commands in src-tauri/src/lib.rs.
// `invoke("name", {args})` crosses into Rust; the argument names must match
// the Rust parameter names (Tauri converts camelCase → snake_case for you).

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { WorkspaceGit } from "./store";
import { isWindows } from "./platform";

export interface Entry {
  name: string;
  path: string;
  isDir: boolean;
}
export interface OpenedFile {
  text: string;
  readOnly: boolean;
  note: string | null;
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

export const listDir = (path: string) => invoke<Entry[]>("list_dir", { path });
export const readFile = (path: string) => invoke<OpenedFile>("read_file", { path });
export const writeFile = (path: string, text: string) => invoke<void>("write_file", { path, text });
export const createPath = (path: string, dir: boolean) => invoke<void>("create_path", { path, dir });
export const renamePath = (from: string, to: string) => invoke<void>("rename_path", { from, to });
export const trashPath = (path: string) => invoke<void>("trash_path", { path });
export const listFiles = (root: string) => invoke<string[]>("list_files", { root });
/** Where a path really points (symlinks resolved), also for a file that doesn't exist yet. */
export const realPath = (path: string) => invoke<string>("real_path", { path });
export const search = (root: string, query: string, regex: boolean, caseSensitive: boolean) =>
  invoke<{ hits: SearchHit[]; truncated: boolean }>("search", { root, query, regex, caseSensitive });
export const paths = () => invoke<Paths>("paths");
/** Opens another Loom window (on a folder, or on the welcome screen). */
export const openWindow = (folder: string | null = null) => invoke<void>("open_window", { folder });
export const sessionReset = () => invoke<void>("session_reset");
export const workspaceGit = (root: string) => invoke<WorkspaceGit>("workspace_git", { root });
/** Watches the workspace for this window (replacing its previous folder); changes arrive as `fs-changed`. */
export const watchStart = (root: string) => invoke<void>("watch_start", { root });
/** A folder's saved session (tabs, layout, terminals) as JSON, or null if there's none yet. */
export const sessionLoad = (folder: string) => invoke<string | null>("session_load", { folder });
export const sessionSave = (folder: string, data: string) => invoke<void>("session_save", { folder, data });
export const localAiLoad = (folder: string) => invoke<string | null>("local_ai_load", { folder });
export const localAiSave = (folder: string, data: string) => invoke<void>("local_ai_save", { folder, data });

export const pty = {
  open: (cwd: string, cols: number, rows: number, env?: Record<string, string>) => invoke<number>("pty_open", { cwd, cols, rows, env }),
  write: (id: number, data: string) => invoke<void>("pty_write", { id, data }),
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
export const joinPath = (a: string, b: string) => (a.endsWith("/") ? a + b : `${a}/${b}`);
export function relativePath(root: string | null, p: string) {
  return root && p.startsWith(root + "/") ? p.slice(root.length + 1) : p;
}
