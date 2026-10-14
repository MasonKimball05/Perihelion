// The Source Control module: stage, unstage, discard, commit and view diffs.
// The git work happens in src-tauri/src/scm.rs.

import { registerCommand } from "../../commands";
import { registerSidebarView, registerTabView, type LoomModule } from "../../moduleApi";
import { getState, subscribe, toast, update } from "../../store";
import { ICONS } from "../../ui/Icon";
import { DiffTab } from "./DiffTab";
import { openDiff, ScmView } from "./ScmView";
import { changeCount, getScm, refreshScm, stage, unstage, useScm } from "./state";
import * as G from "./git";
import { activeEditor } from "../../editor/registry";
import { resolveAll, type Choice } from "./conflicts";
import "./scm.css";

function Badge() {
  const n = changeCount(useScm());
  return n ? <span className="activity-badge">{n > 99 ? "99+" : n}</span> : null;
}

const show = () => update({ sidebar: "scm", sidebarVisible: true });

export const scmModule: LoomModule = {
  id: "scm",
  name: "Source Control",
  description: "Stage, unstage, discard and commit changes, and view diffs.",
  activate() {
    registerSidebarView({ id: "scm", title: "Source Control", icon: ICONS.branch, order: 15, component: ScmView, badge: Badge });
    registerTabView({ id: "scm.diff", component: DiffTab });

    registerCommand({ id: "scm.show", category: "View", title: "Show Source Control", key: "Ctrl-Shift-g", run: show });
    registerCommand({ id: "scm.stageAll", category: "Git", title: "Stage All Changes", run: () => stage().catch((e) => toast(String(e), "error")) });
    registerCommand({ id: "scm.unstageAll", category: "Git", title: "Unstage All Changes", run: () => unstage().catch((e) => toast(String(e), "error")) });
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
      run: () => {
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

    // Re-read status whenever Loom refreshes git (open folder, save, window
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
