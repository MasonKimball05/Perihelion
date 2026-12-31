import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import * as api from "../api";
import { basename } from "../api";
import { allCommands, runCommand } from "../commands";
import { worthOffering } from "../modules/move-in/load";
import { timeAgo } from "../modules/repos/flags";
import type { Repo } from "../modules/repos/types";
import { isRemote } from "../remote";
import { forgetFolder, openFolder, openFolderInNewWindow, recentFolders } from "../workspace";
import { Icon, ICONS } from "./Icon";

/**
 * Perihelion's mark, as in its icon: a planet at the point of its orbit closest
 * to the sun. The orbit is a true one, with the sun at a focus.
 */
function OrbitMark({ size = 72 }: { size?: number }) {
  return (
    <svg className="orbit-mark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <circle cx={18} cy={46} r={15} className="orbit-sun" />
      <ellipse cx={6.2} cy={57.8} rx={47.7} ry={44.7} transform="rotate(-45 6.2 57.8)" className="orbit-path" />
      <circle cx={39.9} cy={24.1} r={6.5} className="orbit-planet" />
    </svg>
  );
}

/** What git says about a folder, in a few words: "main, 3 changed, 1 to push". */
function standing(r: Repo | undefined): string {
  const s = r?.status;
  if (!s) return "";
  const changed = s.staged + s.modified + s.untracked + s.conflicted;
  return [s.branch ?? "no branch", changed && `${changed} changed`, s.ahead && `${s.ahead} to push`, s.behind && `${s.behind} to pull`].filter(Boolean).join(", ");
}

export function Welcome() {
  // Hide recent folders that have since been moved or deleted.
  const [recents, setRecents] = useState<string[]>([]);
  const [repos, setRepos] = useState<Record<string, Repo>>({});
  useEffect(() => {
    let stale = false;
    const all = recentFolders();
    Promise.all(all.map((f) => (isRemote(f) ? f : api.listDir(f).then(() => f, () => null)))).then((ok) => {
      if (stale) return;
      const there = ok.filter((f): f is string => f !== null);
      setRecents(there);
      const folders = there.filter((f) => !isRemote(f));
      invoke<Repo[]>("repos_glance", { folders }).then(
        (list) => !stale && setRepos(Object.fromEntries(list.map((r, i) => [folders[i], r]))),
        () => {}, // the list is fine without it
      );
    });
    return () => {
      stale = true;
    };
  }, []);
  const [moveIn, setMoveIn] = useState(false);
  useEffect(() => {
    if (allCommands().some((c) => c.id === "preferences.moveIn")) void worthOffering().then(setMoveIn, () => {});
  }, []);
  const forget = (f: string) => {
    forgetFolder(f);
    setRecents(recents.filter((r) => r !== f));
  };
  return (
    <div className="welcome">
      <OrbitMark />
      <h1>Perihelion</h1>
      <p className="welcome-lede">Open a folder to start, or pick up where you left off.</p>
      <div className="welcome-actions">
        <button className="primary" onClick={() => openFolder()}>
          Open folder
        </button>
        <button onClick={() => runCommand("repos.dashboard")}>Repos dashboard</button>
        <button onClick={() => runCommand("preferences.settings")}>Settings</button>
        {moveIn && <button onClick={() => runCommand("preferences.moveIn")}>Move in from VS Code</button>}
      </div>
      {recents.length > 0 && (
        <section className="recents" aria-label="Recent folders">
          <h2>Recent</h2>
          <ul>
            {recents.map((f) => {
              const commit = repos[f]?.lastCommit;
              return (
                <li key={f}>
                  <button className="recent-open" onClick={() => openFolder(f)} title={f}>
                    <span className="recent-line">
                      <span className="recent-name">{basename(f)}</span>
                      <span className="recent-git">{standing(repos[f])}</span>
                    </span>
                    <span className="recent-line recent-path">
                      <span className="recent-where">{f.replace(/^(\/Users|\/home|[A-Z]:\/Users)\/[^/]+/, "~")}</span>
                      {commit && <span className="recent-commit">{`${commit.subject}, ${timeAgo(commit.timestamp)}`}</span>}
                    </span>
                  </button>
                  <button className="icon-btn recent-window" title="Open in new window" onClick={() => openFolderInNewWindow(f)}>
                    <Icon d={ICONS.newWindow} size={15} />
                  </button>
                  <button className="icon-btn recent-window" title="Remove from this list" onClick={() => forget(f)}>
                    <Icon d="M6 6l12 12M18 6L6 18" size={15} />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
