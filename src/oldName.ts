// Perihelion was called Loom until January 2027. src-tauri/src/old_name.rs
// copies Loom's files the first time; this covers the names a page uses:
// what it keeps in localStorage (renamed by oldStorage.ts), theme names, and a
// project's .loom folder.

type Store = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

/** "loom.recentFolders" → "perihelion.recentFolders", unless that's there already. */
export function renameKeys(store: Store) {
  const old: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith("loom.")) old.push(key);
  }
  for (const key of old) {
    const name = `perihelion.${key.slice("loom.".length)}`;
    const value = store.getItem(key);
    if (value !== null && store.getItem(name) === null) store.setItem(name, value);
    store.removeItem(key);
  }
}

/** A theme as settings.json may still name it. */
export const themeNow = (name: string) => name.replace(/^Loom (Dark|Light)$/, "Perihelion $1");

export const PROJECT_FOLDER = ".perihelion";
const OLD_PROJECT_FOLDER = ".loom";
export const isProjectFolder = (name: string) => name === PROJECT_FOLDER || name === OLD_PROJECT_FOLDER;

/** Where a project's own file may be. The first one that's there counts, and it's never moved: it may be in someone's repository. */
export const projectFiles = (root: string, name: string) => [PROJECT_FOLDER, OLD_PROJECT_FOLDER].map((folder) => `${root}/${folder}/${name}`);

/** A project's own file, or null when it has none. */
export async function readProjectFile(root: string, name: string, read: (path: string) => Promise<{ text: string }>) {
  for (const path of projectFiles(root, name)) {
    try {
      return { path, label: path.slice(root.length + 1), text: (await read(path)).text };
    } catch {
      /* not there: the next one */
    }
  }
  return null;
}
