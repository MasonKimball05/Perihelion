import { useEffect, useState } from "react";
import * as api from "../api";
import { basename } from "../api";
import { runCommand } from "../commands";
import { openFolder, openFolderInNewWindow, recentFolders } from "../workspace";
import { Icon, ICONS } from "./Icon";

/**
 * Loom's mark: a small plain weave. Vertical warp threads, horizontal weft
 * threads passing alternately over and under them, one weft dyed in the
 * accent colour.
 */
export function WeaveMark({ size = 64 }: { size?: number }) {
  const n = 5;
  const cell = 12;
  const gap = 2;
  const w = n * cell;
  const strips = [];
  // Weft (horizontal) threads first, full length.
  for (let r = 0; r < n; r++) {
    strips.push(
      <rect key={`w${r}`} x={0} y={r * cell + gap} width={w} height={cell - gap * 2} rx={2} className={r === 2 ? "weave-thread" : "weave-weft"} />,
    );
  }
  // Warp (vertical) segments drawn on top only where the warp passes over.
  for (let c = 0; c < n; c++) {
    for (let r = 0; r < n; r++) {
      if ((r + c) % 2 === 0) {
        strips.push(<rect key={`v${c}-${r}`} x={c * cell + gap} y={r * cell} width={cell - gap * 2} height={cell} rx={2} className="weave-warp" />);
      }
    }
  }
  return (
    <svg className="weave-mark" width={size} height={size} viewBox={`0 0 ${w} ${w}`} aria-hidden="true">
      {strips}
    </svg>
  );
}

export function Welcome() {
  // Hide recent folders that have since been moved or deleted.
  const [recents, setRecents] = useState<string[]>([]);
  useEffect(() => {
    const all = recentFolders();
    Promise.all(all.map((f) => api.listDir(f).then(() => f, () => null))).then((ok) =>
      setRecents(ok.filter((f): f is string => f !== null)),
    );
  }, []);
  return (
    <div className="welcome">
      <WeaveMark />
      <h1>Loom</h1>
      <p className="welcome-lede">Open a folder to start, or pick up where you left off.</p>
      <div className="welcome-actions">
        <button className="primary" onClick={() => openFolder()}>
          Open folder
        </button>
        <button onClick={() => runCommand("repos.dashboard")}>Repos dashboard</button>
        <button onClick={() => runCommand("preferences.settings")}>Settings</button>
      </div>
      {recents.length > 0 && (
        <section className="recents" aria-label="Recent folders">
          <h2>Recent</h2>
          <ul>
            {recents.map((f) => (
              <li key={f}>
                <button className="recent-open" onClick={() => openFolder(f)} title={f}>
                  <span className="recent-name">{basename(f)}</span>
                  <span className="recent-path">{f.replace(/^\/Users\/[^/]+/, "~")}</span>
                </button>
                <button className="icon-btn recent-window" title="Open in new window" onClick={() => openFolderInNewWindow(f)}>
                  <Icon d={ICONS.newWindow} size={15} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
