/// <reference types="vite/client" />

/** Made by tools/icons/plugin.ts: pictures by icon name, and which icon goes with what. */
declare module "virtual:file-icons" {
  type Table = Record<string, string>;
  const icons: {
    svg: Table;
    file: string;
    folder: string;
    folderOpen: string;
    names: Table;
    extensions: Table;
    languages: Table;
    folders: Table;
    foldersOpen: Table;
    lightNames: Table;
    lightExtensions: Table;
    license: string;
  };
  export default icons;
}
