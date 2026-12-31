// Edit in place: pick some lines, say what should change, and see the new
// version right there before any of it is yours.
//
//   editHere.ts   the box and the red and green lines
//   ask.ts        Claude or the local model
//   proposal.ts   the prompt, the code in the answer, which lines differ

import { registerCommand } from "../../commands";
import { registerEditorMenuItems } from "../../editor/contextMenu";
import { activeEditorReady } from "../../editor/registry";
import type { PerihelionModule } from "../../moduleApi";
import { toast } from "../../store";
import { activeFilePath } from "../../workspace";
import { editHere } from "./editHere";
import "./edit-here.css";

export const editHereModule: PerihelionModule = {
  id: "edit-here",
  name: "Edit in Place",
  description: "Say what should change in the lines you picked, and accept or reject the new version there.",
  activate() {
    registerCommand({
      id: "editHere.start",
      category: "Edit",
      title: "Edit in Place with AI…",
      key: "Mod-Alt-i",
      run: () =>
        void activeEditorReady().then((view) => {
          const path = activeFilePath();
          if (view && path) editHere(view, path);
          else toast("Open a file first.");
        }),
    });
    registerEditorMenuItems("edit-here", 9, () => [{ label: "Edit in Place with AI…", command: "editHere.start" }]);
  },
};
