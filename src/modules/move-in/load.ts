// Finds VS Code (or an editor built from it) on this computer, reads its files
// without changing them, and brings over what you choose (vscode.ts plans it).

import * as api from "../../api";
import { allCommands, keyFor } from "../../commands";
import { isMac } from "../../keys";
import { isWindows } from "../../platform";
import { SETTINGS_TEMPLATE, stripJsonc } from "../../settings";
import { loadUserSnippets, snippetsDir } from "../../snippets/store";
import { getState } from "../../store";
import { allThemes } from "../../themes";
import { settingsPath } from "../../workspace";
import { install } from "../extensions/installed";
import { putBack, writeSettings, type Change } from "../settings-ui/write";
import { makePlan, writesFor, type Here, type Item, type Plan } from "./vscode";

export interface Source {
  name: string;
  /** Its settings folder, and where its extensions are. */
  user: string;
  extensions: string;
}

/** The editors that keep their settings as VS Code does: name, settings folder, folder in your home. */
const EDITORS: [string, string, string][] = [
  ["VS Code", "Code", ".vscode"],
  ["VS Code Insiders", "Code - Insiders", ".vscode-insiders"],
  ["VSCodium", "VSCodium", ".vscode-oss"],
  ["Cursor", "Cursor", ".cursor"],
  ["Windsurf", "Windsurf", ".windsurf"],
];

const textOf = (path: string) => api.readFile(path).then((f) => f.text, () => undefined);

/** The ones on this computer that have been used. */
export async function findSources(): Promise<Source[]> {
  const { home } = await api.paths();
  const base = isMac ? `${home}/Library/Application Support` : isWindows ? `${home}/AppData/Roaming` : `${home}/.config`;
  const all = EDITORS.map(([name, dir, dot]): Source => ({ name, user: `${base}/${dir}/User`, extensions: `${home}/${dot}/extensions` }));
  const there = await Promise.all(all.map(async (s) => (await Promise.all([`${s.user}/settings.json`, `${s.user}/keybindings.json`, `${s.user}/snippets`].map((p) => api.pathKind(p).catch(() => null)))).some(Boolean)));
  return all.filter((_, i) => there[i]);
}

/** The color themes its extensions add, by the name its settings have for them. */
async function themesOf(source: Source): Promise<Here["extensionThemes"]> {
  const out: Here["extensionThemes"] = new Map();
  const dirs = await api.listDir(source.extensions).catch(() => []);
  await Promise.all(
    dirs.filter((d) => d.isDir).map(async (d) => {
      try {
        const p = JSON.parse((await textOf(`${source.extensions}/${d.name}/package.json`)) ?? "null") as { publisher: string; name: string; contributes?: { themes?: { id?: string; label: string }[] } } | null;
        for (const t of p?.contributes?.themes ?? []) out.set(t.id ?? t.label, { namespace: p!.publisher, name: p!.name, label: t.label });
      } catch {
        /* not one we can use */
      }
    }),
  );
  return out;
}

async function snippetFiles(dir: string) {
  const entries = await api.listDir(dir).catch(() => []);
  const files = entries.filter((e) => !e.isDir && /\.(json|code-snippets)$/.test(e.name));
  return (await Promise.all(files.map(async (e) => ({ name: e.name, text: (await textOf(`${dir}/${e.name}`)) ?? "" })))).filter((f) => f.text.trim());
}

const commandsHere = (): Here["commands"] => allCommands().map((c) => ({ id: c.id, title: c.title, key: keyFor(c.id) }));

export async function planFor(source: Source): Promise<Plan> {
  const [settings, keybindings, snippets, mine, text] = await Promise.all([
    textOf(`${source.user}/settings.json`),
    textOf(`${source.user}/keybindings.json`),
    snippetFiles(`${source.user}/snippets`),
    snippetsDir().then(snippetFiles),
    textOf(settingsPath()),
  ]);
  // Only read every extension when a theme isn't one of ours.
  const known = new Set(allThemes().map((t) => t.name));
  const themed = /"workbench\.(colorTheme|preferred\w+Theme)"/.test(settings ?? "");
  return makePlan(
    { settings, keybindings, snippets },
    {
      settingsText: text ?? SETTINGS_TEMPLATE,
      snippets: new Map(mine.map((f) => [f.name, f.text])),
      themes: [...known],
      extensionThemes: themed ? await themesOf(source) : new Map(),
      commands: commandsHere(),
      mac: isMac,
      os: isMac ? "osx" : isWindows ? "windows" : "linux",
    },
  );
}

export interface Moved {
  count: number;
  settings: Change | null;
  /** Snippet files, with what was in them before; null for a new one. */
  files: { path: string; before: string | null; after: string }[];
  problems: string[];
}

export async function bringIn(items: Item[]): Promise<Moved> {
  const moved: Moved = { count: 0, settings: null, files: [], problems: [] };
  const ready: Item[] = [];
  for (const item of items.filter((i) => !i.file)) {
    if (!item.install) {
      ready.push(item);
      continue;
    }
    const { namespace, name, theme } = item.install;
    try {
      const ext = await install({ namespace, name, displayName: name, description: "", version: "", downloadCount: 0 });
      // Another theme may have had the name first, and then this one's has its extension's after it.
      const got = ext?.themeNames.find((t) => t === theme) ?? ext?.themeNames.find((t) => t.startsWith(`${theme} (`));
      if (got) ready.push({ ...item, writes: [[item.writes[0][0], got]] });
      else moved.problems.push(`${item.label}: ${namespace}.${name} on Open VSX doesn't have “${theme}”.`);
    } catch (e) {
      moved.problems.push(`${item.label}: couldn't install ${namespace}.${name} (${e}).`);
    }
  }
  const writes = writesFor(ready, commandsHere());
  if (writes.length) {
    moved.settings = await writeSettings(writes);
    if (moved.settings) moved.count += ready.length;
    else moved.problems.push("Your settings and shortcuts weren't changed.");
  }

  const dir = await snippetsDir();
  const files = items.filter((i) => i.file);
  if (files.length) await api.createPath(dir, true).catch(() => {});
  for (const { file, label } of files) {
    const path = `${dir}/${file!.name}`;
    try {
      const before = (await api.pathKind(path)) ? (await api.readFile(path)).text : null;
      await api.writeFile(path, file!.text);
      moved.files.push({ path, before, after: file!.text });
      moved.count++;
    } catch (e) {
      moved.problems.push(`Snippets, ${label}: ${e}`);
    }
  }
  if (files.length) await loadUserSnippets(true);
  return moved;
}

/** Puts everything back as it was, but for files changed since: those are named. */
export async function undo(moved: Moved): Promise<string[]> {
  const kept: string[] = [];
  if (moved.settings && !(await putBack(moved.settings))) kept.push("settings.json");
  for (const f of moved.files) {
    if ((await textOf(f.path)) !== f.after) kept.push(api.basename(f.path));
    else if (f.before === null) await api.trashPath(f.path);
    else await api.writeFile(f.path, f.before);
  }
  if (moved.files.length) await loadUserSnippets(true);
  return kept;
}

/** Whether to offer it on the home screen: VS Code is here, and your settings are still as they came. */
export async function worthOffering(): Promise<boolean> {
  if (getState().settingsError) return false;
  const text = (await textOf(settingsPath())) ?? "";
  try {
    if (Object.keys(JSON.parse(stripJsonc(text || "{}")) as object).length) return false;
  } catch {
    return false;
  }
  return (await findSources()).length > 0;
}
