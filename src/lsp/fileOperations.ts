// Which moved files a language server wants to hear about (pure). A server lists
// patterns under capabilities.workspace.fileOperations, one list per event.

import { globMatches } from "../editor/editorconfig";

export interface FileFilter {
  scheme?: string;
  pattern: { glob: string; matches?: "file" | "folder" };
}

export function fileOperation(capabilities: Record<string, unknown>, name: "willRename" | "didRename"): FileFilter[] {
  const all = (capabilities.workspace as { fileOperations?: Record<string, { filters?: FileFilter[] }> } | undefined)?.fileOperations;
  return all?.[name]?.filters ?? [];
}

export function wantsFile(filters: FileFilter[], path: string, isDir: boolean): boolean {
  return filters.some(
    (f) => (!f.scheme || f.scheme === "file") && (!f.pattern.matches || (f.pattern.matches === "folder") === isDir) && globMatches(f.pattern.glob, path.replace(/^\/+/, "")),
  );
}
