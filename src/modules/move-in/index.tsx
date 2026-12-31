// Moving in from VS Code: a screen that reads its settings, shortcuts and
// snippets once, and brings over what you choose.

import { registerCommand } from "../../commands";
import { registerTabView, type PerihelionModule } from "../../moduleApi";
import { openView } from "../../workspace";
import { MoveInTab } from "./MoveInTab";
import "./move-in.css";

export const moveInModule: PerihelionModule = {
  id: "move-in",
  name: "Move In",
  description: "Brings your settings, shortcuts and snippets over from VS Code, or an editor built from it.",
  activate() {
    registerTabView({ id: "moveIn", component: MoveInTab });
    registerCommand({ id: "preferences.moveIn", category: "Preferences", title: "Move In from VS Code…", run: () => openView("moveIn", "Move In") });
  },
};
