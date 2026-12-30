// File icons for the explorer, tabs, quick open and search results: each
// language's own logo, from Material Icon Theme (tools/icons/plugin.ts).
//
//   <FileIcon path="/w/app/views.py" />          a file, by name/extension
//   <FileIcon path="/w/app" folder open />       a folder
//
// Turn them off with "fileIcons": false in settings.json.

import { useStore } from "../store";
import { activeTheme } from "../settings";
import { fileIconFor, folderIconFor, iconUrl } from "./fileIconFor";
import "./file-icons.css";

export function FileIcon({ path, folder = false, open = false, size = 16 }: { path: string; folder?: boolean; open?: boolean; size?: number }) {
  const on = useStore((s) => s.settings.fileIcons !== false);
  const light = useStore((s) => !activeTheme(s.settings).dark);
  if (!on) return null;
  const icon = folder ? folderIconFor(path, open) : fileIconFor(path, light);
  return <img className="file-icon" src={iconUrl(icon)} width={size} height={size} alt="" draggable={false} />;
}
