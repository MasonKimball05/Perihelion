// perihelion:// links from other apps: perihelion://open?path=/a/b.py&line=12&col=5, and
// perihelion://errors with a list of places for the Problems panel (errorList.ts).
// Rust reads them and picks the window (src-tauri/src/links.rs); this opens
// them in it. A link only ever opens or lists files. Any website can send
// one, and opening a folder starts Git and language servers there, so a folder
// you haven't opened before is asked about first.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import * as api from "./api";
import { clearErrorList, errorList, firstInside, respell, setErrorAt, setErrorList, stepIndex, type ErrorList } from "./errorList";
import { folderForLink, type Link } from "./linkFolder";
import { isRemote } from "./remote";
import { getState, subscribe, toast, update } from "./store";
import { openFile, openFolder, recentFolders } from "./workspace";

const take = () => invoke<Link[]>("links_take");
const at = (link: Link) => (link.line ? { line: link.line, col: link.col ?? 1 } : undefined);

/** Goes to one place in the error list. */
export async function openError(at: number) {
  const item = errorList()?.items[at];
  if (!item) return;
  setErrorAt(at);
  await openFile(item.path, { line: item.line, col: item.col ?? 1 });
}

/** F4 / ⇧F4. */
export async function stepError(dir: 1 | -1) {
  const list = errorList();
  if (!list) return toast("No error list. Another app, such as Umbra, can send one after a command fails.");
  await openError(stepIndex(list.at, dir, list.items.length));
}

/** Lists the places in the Problems panel and goes to the first error in this folder. */
async function showErrors(list: ErrorList, root: string) {
  const real = await api.realPath(root).catch(() => root);
  setErrorList({ title: list.title, items: respell(list.items, real, root) }, root);
  update({ panel: "problems", panelVisible: true });
  await openError(firstInside(errorList()!.items, root));
}

/** What a link is for, once its folder is open. */
const show = async (link: Link, path: string, root: string) => {
  if (link.errors) await showErrors(link.errors, root);
  else if (!link.isDir) await openFile(path, at(link));
};

/** Opens a link's folder in this window, which has none open. False if you said no. */
async function openHere(link: Link): Promise<boolean> {
  const before = await Promise.all(
    recentFolders()
      .filter((f) => !isRemote(f))
      .map(async (shown) => ({ shown, real: await api.realPath(shown).catch(() => shown) })),
  );
  const { folder, path, known } = folderForLink(link, before);
  if (!known) {
    const yes = await ask(
      `${folder}\n\nA link from another app asked for this${link.errors ? ", to list errors in it" : link.isDir ? "" : `, to show ${api.basename(path)}`}. Perihelion runs Git and language servers in a folder it opens, so only open one you trust.`,
      { title: `Open “${api.basename(folder)}” in Perihelion?`, kind: "warning", okLabel: "Open", cancelLabel: "Don't Open" },
    );
    if (!yes) return false;
  }
  await openFolder(folder);
  if (getState().root !== folder) return false;
  await show(link, path, folder);
  return true;
}

async function open(link: Link) {
  if (link.error) return toast(link.error, "error");
  const { root } = getState();
  if (!root) return void (await openHere(link));
  const here = link.path === root || (!link.isDir && link.path.startsWith(root + "/"));
  if (here) return show(link, link.path, root);
  // This window went to another folder meanwhile: leave its tabs alone.
  await invoke("links_new_window", { link });
}

// One at a time: a link may be waiting for your answer while the next arrives.
let queue: Promise<number> = Promise.resolve(0);
/** Opens what's waiting, and says how many links that was. */
function openWaiting(): Promise<number> {
  queue = queue.then(async () => {
    const links = await take().catch(() => []);
    for (const link of links) await open(link).catch((e) => toast(String(e), "error"));
    return links.length;
  });
  return queue;
}

/**
 * At startup: opens the links that started Perihelion (or this window). True if one
 * opened a folder. A window made only for a link you said no to closes again.
 */
export async function openStartingLinks(): Promise<boolean> {
  const links = await openWaiting();
  if (getState().root !== null) return true;
  const me = getCurrentWindow();
  if (links > 0 && me.label !== "main") await me.destroy();
  return false;
}

/** Once started: tells Rust which folder this window has, and opens links as they come. */
export async function installLinks() {
  let told: string | null | undefined;
  const tell = () => {
    const { root } = getState();
    if (errorList() && errorList()!.root !== root) clearErrorList(); // its folder was closed
    if (root !== told) void invoke("links_folder", { folder: (told = root) });
  };
  await listen("links-waiting", openWaiting);
  tell();
  subscribe(tell);
  void openWaiting(); // any that came while starting
}
