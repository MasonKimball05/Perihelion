// The Extensions sidebar: what's installed, and a search of Open VSX's themes.

import { useEffect, useRef, useState } from "react";
import { activeTheme } from "../../settings";
import { getState, toast } from "../../store";
import { chooseTheme } from "../core";
import { install, search, uninstall, useInstalled, type InstalledExtension, type SearchResult } from "./installed";
import { LanguagesView } from "./LanguagesView";
import "./extensions.css";

export const focusExtensions = { current: () => {} };

/** 1234 → "1.2K", 935000 → "935K". */
export function shortCount(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, "")}K`;
  return String(n);
}

/** The sidebar: two tabs, language servers and colour themes. */
export function ExtensionsView() {
  const [tab, setTab] = useState<"languages" | "themes">(() => {
    try {
      return localStorage.getItem("loom.extTab") === "themes" ? "themes" : "languages";
    } catch {
      return "languages";
    }
  });
  const pick = (t: "languages" | "themes") => {
    setTab(t);
    try {
      localStorage.setItem("loom.extTab", t);
    } catch {
      /* not critical */
    }
  };
  useEffect(() => {
    // ⌘⇧X focuses the theme search when the Themes tab is showing.
    if (tab === "languages") focusExtensions.current = () => {};
  }, [tab]);
  return (
    <div className="ext-view">
      <div className="ext-tabs" role="tablist">
        {(["languages", "themes"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "active" : ""} onClick={() => pick(t)}>
            {t === "languages" ? "Languages" : "Themes"}
          </button>
        ))}
      </div>
      {tab === "languages" ? <LanguagesView /> : <ThemesView />}
    </div>
  );
}

function ThemesView() {
  // Extensions installed for another feature (no themes) aren't this view's business.
  const installed = useInstalled().filter((e) => e.themes.length > 0);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState<string | null>(null); // id being installed / removed
  const input = useRef<HTMLInputElement>(null);
  const run = useRef(0);

  useEffect(() => {
    focusExtensions.current = () => {
      input.current?.focus();
      input.current?.select();
    };
  }, []);

  // Search as you type; with no query, the most downloaded themes.
  useEffect(() => {
    const id = ++run.current;
    const h = setTimeout(
      async () => {
        setBusy(true);
        try {
          const r = await search(query);
          if (id === run.current) {
            setResults(r);
            setError(null);
          }
        } catch (e) {
          if (id === run.current) setError(String(e));
        } finally {
          if (id === run.current) setBusy(false);
        }
      },
      query ? 300 : 0,
    );
    return () => clearTimeout(h);
  }, [query]);

  async function onInstall(r: SearchResult) {
    const id = `${r.namespace}.${r.name}`;
    setWorking(id);
    try {
      const ext = await install(r);
      if (!ext?.themeNames.length) return toast(`${r.displayName} installed, but none of its themes could be read.`, "error");
      toast(`Installed ${ext.displayName}: ${ext.themeNames.length} theme${ext.themeNames.length === 1 ? "" : "s"}`);
      chooseTheme(ext.themeNames[0]);
    } catch (e) {
      toast(`Couldn't install ${r.displayName}: ${e}`, "error");
    } finally {
      setWorking(null);
    }
  }

  async function onUninstall(ext: InstalledExtension) {
    setWorking(ext.id);
    try {
      const inUse = ext.themeNames.includes(activeTheme(getState().settings).name);
      await uninstall(ext.id);
      toast(inUse ? `Removed ${ext.displayName}. Its theme was in use, so Loom fell back to the default.` : `Removed ${ext.displayName}`);
    } catch (e) {
      toast(`Couldn't remove ${ext.displayName}: ${e}`, "error");
    } finally {
      setWorking(null);
    }
  }

  const installedIds = new Set(installed.map((e) => e.id));

  return (
    <div className="ext-themes">
      <div className="search-box">
        <input ref={input} value={query} placeholder="Search Open VSX themes" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
      </div>

      {installed.length > 0 && (
        <section>
          <div className="ext-heading">
            Installed <span className="badge">{installed.length}</span>
          </div>
          {installed.map((ext) => (
            <div key={ext.id} className="ext-item">
              <div className="ext-title">
                <span className="ext-name">{ext.displayName}</span>
                <span className="muted ext-version">{ext.version}</span>
              </div>
              <div className="muted ext-meta">
                {ext.publisher} · {ext.themeNames.length} theme{ext.themeNames.length === 1 ? "" : "s"}
              </div>
              {ext.problems.map((p) => (
                <div key={p} className="error-text ext-meta">
                  {p}
                </div>
              ))}
              <div className="ext-actions">
                {ext.themeNames.length > 0 && (
                  <button className="link" onClick={() => chooseTheme(ext.themeNames[0])}>
                    Choose theme…
                  </button>
                )}
                <button className="link ext-remove" disabled={working === ext.id} onClick={() => onUninstall(ext)}>
                  {working === ext.id ? "Removing…" : "Uninstall"}
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      <section>
        <div className="ext-heading">
          {query ? "Results" : "Popular themes"}
          <span className="muted ext-source">Open VSX</span>
        </div>
        {error && <div className="sidebar-empty error-text">{error}</div>}
        {!error && !busy && results.length === 0 && <div className="sidebar-empty">No themes found.</div>}
        {results.map((r) => {
          const id = `${r.namespace}.${r.name}`;
          return (
            <div key={id} className="ext-item" title={id}>
              <div className="ext-title">
                <span className="ext-name">{r.displayName}</span>
                <span className="muted ext-downloads" title={`${r.downloadCount.toLocaleString()} downloads`}>
                  ↓ {shortCount(r.downloadCount)}
                </span>
              </div>
              <div className="muted ext-meta">{r.namespace}</div>
              {r.description && <div className="ext-desc">{r.description}</div>}
              <div className="ext-actions">
                <button className="ext-install" disabled={working !== null} onClick={() => onInstall(r)}>
                  {working === id ? "Installing…" : installedIds.has(id) ? "Reinstall" : "Install"}
                </button>
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
