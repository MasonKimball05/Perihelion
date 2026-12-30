// The Tests module: finds the project's tests, runs them, and shows how they
// went in a panel and beside each test in the editor. Run all, or the one at
// the cursor. runners.ts knows the commands, parse.ts their output.

import { registerCommand } from "../../commands";
import { registerPanel, type PerihelionModule } from "../../moduleApi";
import { registerEditorMenuItems } from "../../editor/contextMenu";
import { activeEditor } from "../../editor/registry";
import { toast, update } from "../../store";
import { activeFilePath } from "../../workspace";
import { runTestAt } from "./gutter";
import { followFolder, getTests, loadSuites, runAll, stopTests } from "./state";
import { TestsPanel } from "./TestsPanel";
import "./tests.css";

function atCursor(debug: boolean) {
  const view = activeEditor();
  const path = activeFilePath();
  if (!view || !path || !runTestAt(view, path, debug)) toast("There's no test at the cursor.");
}

const show = () => update({ panel: "tests", panelVisible: true });

export const testsModule: PerihelionModule = {
  id: "tests",
  name: "Tests",
  description: "Run the project's tests and see what passed and failed, in a panel and beside each test.",
  activate() {
    registerPanel({ id: "tests", title: "Tests", order: 12, component: TestsPanel });
    registerCommand({ id: "tests.show", category: "Tests", title: "Show Tests", run: show });
    registerCommand({
      id: "tests.runAll",
      category: "Tests",
      title: "Run All Tests",
      key: "Mod-; a",
      run: async () => {
        show();
        await loadSuites();
        if (getTests().suites.length) runAll();
      },
    });
    registerCommand({
      id: "tests.runAtCursor",
      category: "Tests",
      title: "Run Test at Cursor",
      key: "Mod-; c",
      run: () => atCursor(false),
    });
    registerCommand({ id: "tests.debugAtCursor", category: "Tests", title: "Debug Test at Cursor", key: "Mod-; d", run: () => atCursor(true) });
    registerCommand({ id: "tests.stop", category: "Tests", title: "Stop Tests", run: stopTests });
    registerEditorMenuItems("tests", 4, () => [{ label: "Run Test at Cursor", command: "tests.runAtCursor" }, { label: "Debug Test at Cursor", command: "tests.debugAtCursor" }]);
    followFolder();
  },
};
