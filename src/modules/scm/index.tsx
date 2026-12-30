// The Source Control module: stage, unstage, discard, commit and view diffs.
// The git work happens in src-tauri/src/scm.rs.

import { registerCommand } from "../../commands";
import { registerSidebarView, registerTabView, type PerihelionModule } from "../../moduleApi";
import { getState, subscribe, toast, update } from "../../store";
import { ICONS } from "../../ui/Icon";
import { DiffTab } from "./DiffTab";
import { openDiff, ScmView } from "./ScmView";
import { changeCount, getScm, refreshScm, stage, unstage, useScm } from "./state";
import { reviewChanges } from "./review";
import * as G from "./git";
import { activeEditor } from "../../editor/registry";
import { resolveAll, type Choice } from "./conflicts";
import { RebaseEditor, openRebaseEditor } from "./RebaseEditor";
import { isBlameOn, showBlameCardAtCursor, toggleBlame } from "./blame";
import { gotoChange, revertChangeAtCursor, stageChangeAtCursor } from "./changeGutter";
import type { EditorView } from "@codemirror/view";
import * as api from "../../api";
import { setSettingInText } from "../../settings";
import { broadcastSettingsChanged, loadSettings, settingsPath } from "../../workspace";
import "./scm.css";

/** Runs `f` with the active file editor and its path. */
function withEditor(f: (v: EditorView, path: string) => unknown) {
  const t = getState().tabs.find((x) => x.id === getState().active);
  if (t?.kind !== "file") return toast("Open a file first.");
  // Right after opening (or from --command at startup, before the window has
  // drawn) the editor may not exist yet: wait for it without holding anything up.
  // Queued, so several in a row still run in order.
  editorQueue = editorQueue.then(async () => {
    for (let i = 0; i < 100 && !activeEditor(); i++) await new Promise((r) => setTimeout(r, 100));
    const v = activeEditor();
    if (v) await f(v, t.path);
  }).catch((e) => toast(String(e), "error"));
}
let editorQueue: Promise<void> = Promise.resolve();

/** Flips one boolean in ~/.perihelion/settings.json, touching only that line. */
async function toggleSetting(key: "gitLineBlame") {
  const on = !getState().settings[key];
  const path = settingsPath();
  await api.writeFile(path, setSettingInText((await api.readFile(path)).text, key, on));
  await loadSettings();
  await broadcastSettingsChanged();
  return on;
}

function Badge() {
  const n = changeCount(useScm());
  return n ? <span className="activity-badge">{n > 99 ? "99+" : n}</span> : null;
}

const show = () => update({ sidebar: "scm", sidebarVisible: true });

export const scmModule: PerihelionModule = {
  id: "scm",
  name: "Source Control",
  description: "Stage, unstage, discard and commit changes, and view diffs.",
  activate() {
    registerSidebarView({ id: "scm", title: "Source Control", icon: ICONS.branch, order: 15, component: ScmView, badge: Badge });
    registerTabView({ id: "scm.diff", component: DiffTab });
    registerTabView({ id: "scm.rebase", component: RebaseEditor });

    registerCommand({ id: "scm.show", category: "View", title: "Show Source Control", key: "Ctrl-Shift-g", run: show });
    registerCommand({ id: "scm.stageAll", category: "Git", title: "Stage All Changes", run: () => stage().catch((e) => toast(String(e), "error")) });
    registerCommand({ id: "scm.unstageAll", category: "Git", title: "Unstage All Changes", run: () => unstage().catch((e) => toast(String(e), "error")) });
    registerCommand({
      id: "scm.review",
      category: "Git",
      title: "Review Changes with Claude",
      run: () => {
        const s = getScm();
        if (!s || !changeCount(s)) return toast("There are no changes to review.");
        show();
        void reviewChanges(s.top, s.staged.length > 0);
      },
    });
    registerCommand({ id: "scm.refresh", category: "Git", title: "Refresh Source Control", run: refreshScm });
    const fail = (e: unknown) => toast(String(e), "error");
    const cmds: [string, string, () => unknown][] = [
      ["git.switchBranch", "Switch Branch…", G.branchPicker],
      ["G.createBranch", "Create Branch…", () => G.createBranch()],
      ["G.sync", "Sync (pull, then push)", G.sync],
      ["G.pull", "Pull", () => G.pull()],
      ["git.pullRebase", "Pull (rebase)", () => G.pull(true)],
      ["G.push", "Push", () => G.push()],
      ["git.forcePush", "Force Push (with lease)…", () => G.push(true)],
      ["git.fetch", "Fetch", G.fetchAll],
      ["git.stash", "Stash Changes…", G.stashChanges],
      ["git.undoCommit", "Undo Last Commit…", G.undoLastCommit],
      ["git.continue", "Continue Merge / Rebase", G.continueOp],
      ["git.skip", "Skip Commit (rebase)", G.skipOp],
      ["git.abort", "Abort Merge / Rebase…", G.abortOp],
      ["git.createPr", "Create Pull Request…", G.createPullRequest],
      ["git.interactiveRebase", "Interactive Rebase…", openRebaseEditor],
      ["git.toggleBlame", "Toggle Blame (who changed each line)", () => (toggleBlame(), toast(isBlameOn() ? "Blame on. Hover a name for the commit." : "Blame off."))],
      ["git.toggleLineBlame", "Toggle Current Line Blame", async () => toast((await toggleSetting("gitLineBlame")) ? "Showing who changed the current line." : "Current line blame off.")],
      ["git.nextChange", "Go to Next Change", () => withEditor((v) => gotoChange(v, 1))],
      ["git.previousChange", "Go to Previous Change", () => withEditor((v) => gotoChange(v, -1))],
      ["git.stageChange", "Stage Change at Cursor", () => withEditor((v, path) => stageChangeAtCursor(v, path))],
      ["git.revertChange", "Revert Change at Cursor (in the editor)", () => withEditor((v) => revertChangeAtCursor(v))],
      ["git.showLineCommit", "Show Commit for Current Line", () => withEditor((v) => showBlameCardAtCursor(v))],
      ["git.refreshPrs", "Refresh Pull Requests", () => G.refreshPullRequests(true)],
    ];
    for (const [id, title, run] of cmds) registerCommand({ id, category: "Git", title, run: async () => void (await Promise.resolve(run()).catch(fail)) });
    // Resolve every conflict in the open file one way.
    for (const [choice, label] of [["current", "Current"], ["incoming", "Incoming"], ["both", "Both"]] as [Choice, string][]) {
      registerCommand({
        id: `git.acceptAll${label}`,
        category: "Git",
        title: `Accept All ${label} (conflicts in this file)`,
        run: () => {
          const v = activeEditor();
          if (!v) return;
          const text = v.state.doc.toString();
          const next = resolveAll(text, choice);
          if (next === text) return toast("This file has no conflicts.");
          v.dispatch({ changes: { from: 0, to: text.length, insert: next } });
          toast("Resolved. Save the file, then stage it to mark it resolved.");
        },
      });
    }
    registerCommand({
      id: "scm.openChanges",
      category: "Git",
      title: "Open Changes (diff of this file)",
      run: async () => {
        if (getScm() === undefined) await refreshScm(); // e.g. from --command at startup
        const s = getScm();
        const t = getState().tabs.find((x) => x.id === getState().active);
        if (!s || t?.kind !== "file" || !t.path.startsWith(s.top + "/")) return toast("This file isn't in the repository.");
        const rel = t.path.slice(s.top.length + 1);
        const unstaged = s.changes.find((c) => c.path === rel);
        const staged = s.staged.find((c) => c.path === rel);
        if (unstaged) openDiff(s, unstaged, false);
        else if (staged) openDiff(s, staged, true);
        else toast("This file has no changes.");
      },
    });

    // Re-read status whenever Perihelion refreshes git (open folder, save, window
    // focus, file operations): those all replace state.git.
    let git = getState().git;
    let root = getState().root;
    subscribe(() => {
      const s = getState();
      if (s.git !== git || s.root !== root) {
        git = s.git;
        root = s.root;
        refreshScm();
      }
    });
    refreshScm();
  },
};
