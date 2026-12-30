// Which icon a file or folder gets. Pure (no React) so it's unit-tested. As in
// VS Code: the whole name first (Dockerfile, package.json), then the longest
// extension (test.ts before ts), then the language Perihelion opens it as.

import icons from "virtual:file-icons";
import { languageFor, PLAIN } from "../editor/languages";

const own = (table: Record<string, string>, key: string) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);

/** Perihelion's own answers where the set has none, or one that's wrong here. */
const MINE: Record<string, string> = { pl: "perl", v: "verilog", el: "lisp" };

export function fileIconFor(path: string, light = false): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const named = (light && own(icons.lightNames, name)) || own(icons.names, name);
  if (named) return named;
  for (let dot = name.indexOf("."); dot >= 0; dot = name.indexOf(".", dot + 1)) {
    const ext = name.slice(dot + 1);
    const mine = own(MINE, ext);
    if (mine) return mine;
    const found = (light && own(icons.lightExtensions, ext)) || own(icons.extensions, ext);
    if (found) return found;
  }
  const language = languageFor(path);
  return (language !== PLAIN && own(icons.languages, language.id)) || icons.file;
}

export function folderIconFor(path: string, open: boolean): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return own(open ? icons.foldersOpen : icons.folders, name) ?? (open ? icons.folderOpen : icons.folder);
}

const urls = new Map<string, string>();
/** The picture itself, as an address an <img> takes. */
export function iconUrl(icon: string): string {
  let url = urls.get(icon);
  if (!url) urls.set(icon, (url = `data:image/svg+xml,${encodeURIComponent(icons.svg[icon] ?? icons.svg[icons.file])}`));
  return url;
}
