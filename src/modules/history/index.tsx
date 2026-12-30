// Local History: every version of a file Perihelion has seen, outside git (your
// saves, the local model's edits, outside changes to open files), with diffs
// and Restore, and "undo what the local model did". Recording is in
// src/history.ts; storage in src-tauri/src/history.rs.
//
//   HistoryTab.tsx   the tabs: one file's versions, or the project's recent changes
//   plan.ts          what undo means (pure, tested)
//   restore.ts       putting versions back
//   open.ts          opening the tabs

import { registerCommand } from "../../commands";
import { registerTabView, type PerihelionModule } from "../../moduleApi";
import { registerEditorMenuItems } from "../../editor/contextMenu";
import { getState, subscribe } from "../../store";
import { activeFilePath } from "../../workspace";
import { pruneHistory } from "../../history";
import { HistoryTab } from "./HistoryTab";
import { openFileHistory, openProjectHistory } from "./open";
import "./history.css";

export const historyModule: PerihelionModule = {
  id: "history",
  name: "Local History",
  description: "Every version of your files Perihelion has seen (saves, the local model's edits, outside changes), with diffs, Restore, and undo for the local model's changes.",
  activate() {
    registerTabView({ id: "history", component: HistoryTab });
    registerCommand({
      id: "history.file",
      category: "Local History",
      title: "Show History for This File",
      run: () => {
        const p = activeFilePath();
        if (p) openFileHistory(p);
      },
    });
    registerCommand({ id: "history.project", category: "Local History", title: "Show Recent Changes in This Folder", run: openProjectHistory });
    registerEditorMenuItems("history", 30, () => [{ label: "Show Local History", command: "history.file" }]);

    // Old versions go at each folder open (30 days, 100 per file).
    let root = getState().root;
    if (root) void pruneHistory(root);
    subscribe(() => {
      const next = getState().root;
      if (next && next !== root) void pruneHistory(next);
      root = next;
    });
  },
};
