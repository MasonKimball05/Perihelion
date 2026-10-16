// Opening the Local History tabs (also used by the Explorer's and the editor's menus).

import { basename } from "../../api";
import { getState, toast } from "../../store";
import { openView } from "../../workspace";

/** A file's history; `path` relative to the project or absolute. */
export function openFileHistory(path: string) {
  const root = getState().root;
  if (!root) return toast("Open a folder first.");
  const prefix = root.replace(/[\\/]+$/, "") + "/";
  const rel = path.startsWith(prefix) ? path.slice(prefix.length) : path;
  openView("history", `History: ${basename(rel)}`, { path: rel });
}

export function openProjectHistory() {
  if (!getState().root) return toast("Open a folder first.");
  openView("history", "Local History", {});
}
