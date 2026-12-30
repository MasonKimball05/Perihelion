// Folders on another machine (the PC), through its Homebase: Perihelion names them
// homebase://<project>/<path>, and api.ts sends file calls on those paths
// here instead of to the local disk. Homebase does the work there
// (internal/projects/remote.go); src-tauri/src/remote.rs is the HTTP.
//
// Settings (yours only; a project's .perihelion/settings.json can't set these
// until you trust it):
//   "remote": {
//     "homebase": "http://my-pc:8090",  // "" = from localAi.host when it ends in /ollama
//     "token": "…",                           // remote-token.txt next to homebase.json there
//     "sshHost": "Admin@my-pc"           // for terminals in a remote folder
//   }
//
// What runs locally on a folder (language servers, git, the file watcher,
// Run/Debug, the checks, search by meaning) stays off for remote ones.

import { invoke } from "@tauri-apps/api/core";
import { getState } from "./store";

export const SCHEME = "homebase://";

export interface RemoteSettings {
  homebase: string;
  token: string;
  sshHost: string;
}

export const isRemote = (p: string | null | undefined): p is string => !!p && p.startsWith(SCHEME);

/** homebase://perihelion/src/a.ts → { project: "perihelion", rel: "src/a.ts" }. */
export function parseRemote(p: string): { project: string; rel: string } {
  const rest = p.slice(SCHEME.length);
  const i = rest.indexOf("/");
  return i < 0 ? { project: rest, rel: "" } : { project: rest.slice(0, i), rel: rest.slice(i + 1).replace(/\/+$/, "") };
}

export const remotePath = (project: string, rel = "") => `${SCHEME}${project}${rel ? `/${rel}` : ""}`;

/** The Homebase address: remote.homebase, or the Local AI host without its /ollama. */
export function homebaseBase(remote: Partial<RemoteSettings> | undefined, localAiHost: string): string {
  const set = remote?.homebase?.trim();
  if (set) return set.replace(/\/+$/, "");
  const m = /^(https?:\/\/[^/]+)\/ollama\/?$/.exec(localAiHost.trim());
  return m ? m[1] : "";
}

export function remoteSettings(): RemoteSettings {
  const st = getState().settings as { remote?: Partial<RemoteSettings>; localAi?: { host?: string } };
  return {
    homebase: homebaseBase(st.remote, st.localAi?.host ?? ""),
    token: st.remote?.token?.trim() ?? "",
    sshHost: st.remote?.sshHost?.trim() ?? "",
  };
}

type Query = Record<string, string | undefined>;

async function call<T>(project: string | null, op: string, query: Query = {}, body?: string): Promise<T> {
  const { homebase, token } = remoteSettings();
  if (!homebase) throw new Error('Set "remote": { "homebase": "http://<pc>:<port>" } in Settings to open folders on another machine.');
  if (!token) throw new Error('Set "remote": { "token": "…" } in Settings (remote-token.txt next to homebase.json on that machine).');
  const q = Object.entries(query).filter((e): e is [string, string] => e[1] !== undefined);
  const text = await invoke<string>("remote_call", { base: homebase, token, project, op, query: q, body: body ?? null });
  return JSON.parse(text) as T;
}

export interface RemoteProject {
  id: string;
  name: string;
  path: string;
  branch?: string;
}

export const remoteProjects = () => call<RemoteProject[]>(null, "projects");

// The file calls, in api.ts's shapes (paths as homebase://… again).

type Entry = { name: string; path: string; isDir: boolean };

export async function remoteListDir(path: string): Promise<Entry[]> {
  const { project, rel } = parseRemote(path);
  const entries = await call<Entry[]>(project, "list", { path: rel });
  return entries.map((e) => ({ ...e, path: remotePath(project, e.path) }));
}

export function remoteReadFile(path: string) {
  const { project, rel } = parseRemote(path);
  return call<{ text: string; readOnly: boolean; note: string | null }>(project, "read", { path: rel });
}

export async function remoteWriteFile(path: string, text: string): Promise<void> {
  const { project, rel } = parseRemote(path);
  await call(project, "write", { path: rel }, text);
}

export async function remoteCreate(path: string, dir: boolean): Promise<void> {
  const { project, rel } = parseRemote(path);
  await call(project, "create", { path: rel, dir: dir ? "1" : undefined });
}

export async function remoteRename(from: string, to: string): Promise<void> {
  const a = parseRemote(from);
  const b = parseRemote(to);
  if (a.project !== b.project) throw new Error("Can't move files between projects on the other machine.");
  await call(a.project, "rename", { from: a.rel, to: b.rel });
}

/** Moved to a holding folder on that machine (Homebase's answer says where), not deleted. */
export async function remoteTrash(path: string): Promise<void> {
  const { project, rel } = parseRemote(path);
  await call(project, "delete", { path: rel });
}

/** Every file, relative to the project (like list_files). */
export function remoteListFiles(root: string) {
  return call<string[]>(parseRemote(root).project, "files");
}

export function remoteSearch(root: string, query: string, regex: boolean, caseSensitive: boolean) {
  return call<{ hits: { path: string; line: number; start: number; end: number; text: string }[]; truncated: boolean }>(parseRemote(root).project, "search", {
    q: query,
    regex: regex ? "1" : undefined,
    case: caseSensitive ? "1" : undefined,
  });
}

// ---------------- terminals ----------------

let projectCache: { at: number; list: RemoteProject[] } | null = null;

/** Where a project is on the other machine (C:\Users\…\perihelion), from Homebase's list. */
export async function remoteProjectPath(project: string): Promise<string | null> {
  if (!projectCache || Date.now() - projectCache.at > 60_000) projectCache = { at: Date.now(), list: await remoteProjects() };
  return projectCache.list.find((p) => p.id === project)?.path ?? null;
}

/**
 * The line a local shell runs to get a shell in `dir` on the other machine.
 * Single quotes around the remote part read the same in zsh, bash and
 * PowerShell. Windows' OpenSSH starts cmd.exe, which cd's and hands over to
 * PowerShell; anything else gets a login shell.
 */
export function sshCommand(sshHost: string, dir: string): string {
  // No leading "-": ssh would read it as an option (-oProxyCommand=…).
  if (!/^[A-Za-z0-9_][A-Za-z0-9._@-]*$/.test(sshHost)) throw new Error(`Not an SSH host: ${sshHost}`);
  if (/['"\r\n]/.test(dir)) throw new Error(`Can't cd into a folder with quotes in its name over SSH: ${dir}`);
  const windows = /^[A-Za-z]:[\\/]/.test(dir);
  const inner = windows ? `cd /d "${dir}" && powershell -NoLogo` : `cd "${dir}" && exec $SHELL -l`;
  return `ssh -t ${sshHost} '${inner}'`;
}

/** For a terminal in a remote folder: start in your home folder here and ssh over. */
export async function sshTerminal(cwd: string): Promise<string> {
  const { sshHost } = remoteSettings();
  if (!sshHost) throw new Error('Set "remote": { "sshHost": "user@machine" } in Settings for terminals in a remote folder.');
  const { project, rel } = parseRemote(cwd);
  const base = await remoteProjectPath(project);
  if (!base) throw new Error(`Homebase doesn't list ${project}.`);
  const sep = /^[A-Za-z]:[\\/]/.test(base) ? "\\" : "/";
  return sshCommand(sshHost, rel ? `${base}${sep}${rel.split("/").join(sep)}` : base);
}
