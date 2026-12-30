// The file icons, from Material Icon Theme (MIT, © Material Extensions), put
// into the app when it's built. `import icons from "virtual:file-icons"` gives
// the pictures and which names and extensions they go with.

// @ts-expect-error no @types/node here
import { readFileSync } from "node:fs";
// @ts-expect-error no @types/node here
import { createRequire } from "node:module";
// @ts-expect-error no @types/node here
import { dirname, join } from "node:path";

const ID = "virtual:file-icons";

type Table = Record<string, string>;
interface Manifest {
  iconDefinitions: Record<string, { iconPath: string }>;
  file: string;
  folder: string;
  folderExpanded: string;
  fileNames: Table;
  fileExtensions: Table;
  languageIds: Table;
  folderNames: Table;
  folderNamesExpanded: Table;
  light: Partial<Pick<Manifest, "fileNames" | "fileExtensions" | "folderNames" | "folderNamesExpanded">>;
}

export function readIcons() {
  const root = dirname(createRequire(import.meta.url).resolve("material-icon-theme/package.json"));
  const m: Manifest = JSON.parse(readFileSync(join(root, "dist/material-icons.json"), "utf8"));
  const tables = {
    names: m.fileNames,
    extensions: m.fileExtensions,
    languages: m.languageIds,
    folders: m.folderNames,
    foldersOpen: m.folderNamesExpanded,
    // The few that need another picture on a light background.
    lightNames: m.light.fileNames ?? {},
    lightExtensions: m.light.fileExtensions ?? {},
  };
  const svg: Table = {};
  for (const icon of [m.file, m.folder, m.folderExpanded, ...Object.values(tables).flatMap((t) => Object.values(t))]) {
    const path = m.iconDefinitions[icon]?.iconPath;
    if (path && !svg[icon]) svg[icon] = readFileSync(join(root, "dist", path), "utf8").trim();
  }
  return { svg, file: m.file, folder: m.folder, folderOpen: m.folderExpanded, ...tables, license: readFileSync(join(root, "LICENSE"), "utf8") };
}

export function fileIcons() {
  return {
    name: "perihelion-file-icons",
    resolveId: (id: string) => (id === ID ? `\0${ID}` : undefined),
    load: (id: string) => (id === `\0${ID}` ? `export default JSON.parse(${JSON.stringify(JSON.stringify(readIcons()))})` : undefined),
  };
}
