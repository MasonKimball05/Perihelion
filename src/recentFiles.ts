// The files you've been in, newest first, for Go to File with nothing typed.
// Kept with the folder's session.

import { getState, subscribe, activeTab } from "./store";
import { pathOnDisk } from "./editor/untitled";
import { registerSessionPart, sessionPartChanged } from "./sessionParts";

const MOST = 50;

/** `path` at the front of the list. */
export const visited = (list: string[], path: string) => [path, ...list.filter((p) => p !== path)].slice(0, MOST);

let recent: string[] = [];
/** Newest first, without the file you're in. */
export const recentFiles = () => recent.filter((p) => p !== pathOnDisk(activeTab()));
/** Files moved: they're listed where they are now. */
export const repathRecent = (where: (path: string) => string) => void (recent = [...new Set(recent.map(where))]);

export function installRecentFiles() {
  registerSessionPart("recentFiles", {
    save: () => (recent.length ? recent : undefined),
    restore: (v) => {
      const saved = Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : [];
      recent = [...recent, ...saved.filter((p) => !recent.includes(p))].slice(0, MOST);
    },
  });
  let root = getState().root;
  let last: string | null = null;
  subscribe(() => {
    const s = getState();
    if (s.root !== root) {
      root = s.root;
      recent = [];
      last = null;
    }
    const path = pathOnDisk(activeTab(s));
    if (!path || path === last) return;
    last = path;
    recent = visited(recent, path);
    sessionPartChanged();
  });
}
