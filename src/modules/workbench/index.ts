// Editor groups, file watching and session restore: the commands for them,
// and the session autosave. The machinery lives in src/editor/groups.ts,
// src/editor/diskSync.ts and src/session.ts.

import { registerCommand } from "../../commands";
import type { PerihelionModule } from "../../moduleApi";
import { focusGroup, moveActiveTab, splitEditor } from "../../editor/groupActions";
import { reloadFromDisk } from "../../editor/diskSync";
import { installSessionSaving } from "../../session";
import { activeFilePath } from "../../workspace";
import { isMac } from "../../keys";

export const workbenchModule: PerihelionModule = {
  id: "workbench",
  name: "Editor Groups & Sessions",
  description: "Split editors, reloading files changed on disk, and reopening each folder the way you left it.",
  activate() {
    registerCommand({ id: "view.splitEditor", category: "View", title: "Split Editor Right", key: "Mod-\\", run: splitEditor });
    for (const n of [1, 2, 3]) {
      registerCommand({ id: `view.focusGroup${n}`, category: "View", title: `Focus Editor Group ${n}`, key: `Mod-${n}`, run: () => focusGroup(n - 1) });
    }
    registerCommand({ id: "view.moveEditorRight", category: "View", title: "Move Editor into Next Group", key: isMac ? "Ctrl-Mod-ArrowRight" : "Mod-Alt-ArrowRight", run: () => moveActiveTab(1) });
    registerCommand({ id: "view.moveEditorLeft", category: "View", title: "Move Editor into Previous Group", key: isMac ? "Ctrl-Mod-ArrowLeft" : "Mod-Alt-ArrowLeft", run: () => moveActiveTab(-1) });
    registerCommand({
      id: "file.revert",
      category: "File",
      title: "Revert File (reload from disk)",
      run: () => {
        const p = activeFilePath();
        if (p) reloadFromDisk(p);
      },
    });
    installSessionSaving();
  },
};
