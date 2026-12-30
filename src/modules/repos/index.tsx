// The Repos module: Repo Radar's dashboard and KrakenLite's History view.
//
// History is KrakenLite's own UI (src/graph/app.js + app.css, shared with
// the krakenlite and repo-radar repos), loaded in an iframe. It talks to the
// kl_* Rust commands in src-tauri/src/repos/, exactly as in Repo Radar.

import { useEffect, useRef, useState } from "react";
import { registerCommand } from "../../commands";
import { registerSidebarView, registerTabView, type PerihelionModule, type ViewTab } from "../../moduleApi";
import * as api from "../../api";
import { basename, dirname } from "../../api";
import { getState, toast, useStore } from "../../store";
import { openFile, openFolder, openFolderInNewWindow, openView } from "../../workspace";
import { ICONS } from "../../ui/Icon";
import { ReposDashboard } from "./ReposDashboard";
import { reposRootFrom } from "./root";
import { pressable } from "../../ui/pressable";

const currentReposRoot = async () => reposRootFrom(getState().settings.repos.root, await api.paths());

export function openHistory(root: string, repo: string) {
  openView("repos.history", `${repo} — History`, { root, repo });
}

/** History for the open workspace's own repo. */
function historyForWorkspace() {
  const top = getState().git.top;
  if (!top) return toast("The open folder isn't inside a git repository.", "error");
  openHistory(dirname(top), basename(top));
}

function DashboardTab({ tab, active }: { tab: ViewTab; active: boolean }) {
  return <ReposDashboard root={tab.props.root} active={active} />;
}

function HistoryTab({ tab }: { tab: ViewTab }) {
  const src = `graph.html?${new URLSearchParams({ root: tab.props.root, repo: tab.props.repo })}`;
  const frame = useRef<HTMLIFrameElement>(null);
  // The History page asks to open a file (e.g. one with conflicts) in an
  // editor tab. Only from this tab's own frame, and only inside its repo.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.data?.kl !== "open-file") return;
      const rel = String(e.data.path || "");
      if (!rel || rel.startsWith("/") || rel.split("/").includes("..")) return;
      openFile(`${tab.props.root}/${tab.props.repo}/${rel}`);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [tab.props.root, tab.props.repo]);
  return <iframe ref={frame} className="history-frame" title={tab.title} src={src} />;
}

/** A sidebar list of repos: click to open one in Perihelion, or see its history. */
function ReposSidebar() {
  const [repos, setRepos] = useState<string[]>([]);
  const [root, setRoot] = useState("");
  const setting = useStore((s) => s.settings.repos.root);
  useEffect(() => {
    let stale = false;
    api.paths().then(async (p) => {
      const dir = reposRootFrom(setting, p);
      const entries = await api.listDir(dir).catch(() => []);
      if (stale) return;
      setRoot(dir);
      setRepos(entries.filter((e) => e.isDir && !e.name.startsWith(".")).map((e) => e.name));
    });
    return () => {
      stale = true;
    };
  }, [setting]);
  return (
    <div className="repo-list">
      <div className="sidebar-toolbar">
        <span className="root-name">{basename(root)}</span>
        <button className="link" onClick={() => openView("repos.dashboard", "Repos", { root })}>
          Dashboard
        </button>
      </div>
      <div className="tree">
        {repos.map((r) => (
          <div key={r} className="tree-row repo-row" title={`${root}/${r}`}>
            <span className="tree-name" {...pressable(() => openFolder(`${root}/${r}`))}>
              {r}
            </span>
            <button className="icon-btn small" title="Open in new window" onClick={() => openFolderInNewWindow(`${root}/${r}`)}>
              ⧉
            </button>
            <button className="icon-btn small" title="History" onClick={() => openHistory(root, r)}>
              ⎇
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

export const reposModule: PerihelionModule = {
  id: "repos",
  name: "Repos",
  description: "Repo Radar's dashboard and KrakenLite's commit graph, inside Perihelion.",
  activate() {
    registerTabView({ id: "repos.dashboard", component: DashboardTab });
    registerTabView({ id: "repos.history", component: HistoryTab });
    registerSidebarView({ id: "repos", title: "Repos", icon: ICONS.repos, order: 20, component: ReposSidebar });
    registerCommand({
      id: "repos.dashboard",
      category: "Repos",
      title: "Show Dashboard",
      key: "Mod-Shift-r",
      run: async () => openView("repos.dashboard", "Repos", { root: await currentReposRoot() }),
    });
    registerCommand({ id: "repos.history", category: "Git", title: "Show History (commit graph)", key: "Mod-Shift-h", run: historyForWorkspace });
  },
};
