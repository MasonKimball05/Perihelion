// Compare: two files, a file or a selection with the clipboard, or your edits
// with the saved file. The keys are VS Code's.

import { registerCommand } from "../../commands";
import { registerTabView, type PerihelionModule } from "../../moduleApi";
import { CompareTab } from "./CompareTab";
import { compareWithClipboard, compareWithFile, compareWithSaved } from "./open";

export const compareModule: PerihelionModule = {
  id: "compare",
  name: "Compare",
  description: "Two files side by side, or a file with the clipboard or with its saved version.",
  activate() {
    registerTabView({ id: "compare", component: CompareTab });
    registerCommand({ id: "compare.file", category: "File", title: "Compare Active File With…", run: compareWithFile });
    registerCommand({ id: "compare.clipboard", category: "File", title: "Compare with Clipboard", key: "Mod-k c", run: compareWithClipboard });
    registerCommand({ id: "compare.saved", category: "File", title: "Compare with Saved", key: "Mod-k d", run: compareWithSaved });
  },
};
