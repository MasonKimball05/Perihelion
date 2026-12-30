// The Extensions sidebar: language servers, and Open VSX's themes and snippets
// (what's installed, and a search).

import { useEffect, useRef, useState } from "react";
import { activeTheme } from "../../settings";
import { getState, toast } from "../../store";
import { chooseTheme } from "../core";
import { install, search, uninstall, useInstalled, type InstalledExtension, type SearchResult } from "./installed";
import { LanguagesView } from "./LanguagesView";
import "./extensions.css";
import { keyText } from "../../commands";

export const focusExtensions = { current: () => {} };
/** Switches the sidebar's tab from outside (e.g. "Find Snippet Extensions…"). */
export const showExtensionsTab = { current: (_t: Tab) => {} };

type Tab = "languages" | "themes" | "snippets";
const TABS: { id: Tab; label: string }[] = [
  { id: "languages", label: "Languages" },
  { id: "themes", label: "Themes" },
  { id: "snippets", label: "Snippets" },
];

/** 1234 → "1.2K", 935000 → "935K". */
export function shortCount(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, "")}K`;
  return String(n);
}

/** The sidebar: three tabs, language servers, colour themes and snippets. */
export function ExtensionsView() {
  const [tab, setTab] = useState<Tab>(() => {
    try {
      const saved = localStorage.getItem("perihelion.extTab");
      return TABS.some((t) => t.id === saved) ? (saved as Tab) : "languages";
    } catch {
      return "languages";
    }
  });
  const pick = (t: Tab) => {
    setTab(t);
    try {
      localStorage.setItem("perihelion.extTab", t);
    } catch {
      /* not critical */
    }
  };
  useEffect(() => {
    // ⌘⇧X focuses the search when the Themes or Snippets tab is showing.
    if (tab === "languages") focusExtensions.current = () => {};
  }, [tab]);
  useEffect(() => {
    showExtensionsTab.current = pick;
    return () => void (showExtensionsTab.current = () => {});
  });
  return (
    <div className="ext-view">
      <div className="ext-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "active" : ""} onClick={() => pick(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "languages" ? <LanguagesView /> : <CatalogView key={tab} kind={tab} />}
    </div>
  );
}

/** What differs between the Themes and Snippets tabs. */
const KINDS = {
  themes: { category: "Themes", noun: "themes", has: (e: InstalledExtension) => e.themes.length > 0 },
  snippets: { category: "Snippets", noun: "snippets", has: (e: InstalledExtension) => (e.snippets?.length ?? 0) > 0 },
} as const;

/** "python, html" for an extension's snippet files. */
const snippetLanguages = (e: InstalledExtension) => [...new Set((e.snippets ?? []).map((s) => s.language ?? "several languages"))].join(", ");

function CatalogView({ kind }: { kind: "themes" | "snippets" }) {
  const k = KINDS[kind];
  // Extensions installed for another feature aren't this view's business.
  const installed = useInstalled().filter(k.has);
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
          const r = await search(query, k.category);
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
  }, [query, k.category]);

  async function onInstall(r: SearchResult) {
    const id = `${r.namespace}.${r.name}`;
    setWorking(id);
    try {
      const ext = await install(r);
      if (kind === "snippets") {
        if (!ext?.snippets?.length) return toast(`${r.displayName} installed, but it has no snippets Perihelion can read.`, "error");
        return toast(`Installed ${ext.displayName}: snippets for ${snippetLanguages(ext)}. Type a prefix in the editor, or ${keyText("palette.commands")} → Insert Snippet.`);
      }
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
      toast(inUse ? `Removed ${ext.displayName}. Its theme was in use, so Perihelion fell back to the default.` : `Removed ${ext.displayName}`);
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
        <input ref={input} value={query} placeholder={`Search Open VSX ${k.noun}`} spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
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
                {ext.publisher} ·{" "}
                {kind === "snippets" ? `snippets for ${snippetLanguages(ext)}` : `${ext.themeNames.length} theme${ext.themeNames.length === 1 ? "" : "s"}`}
              </div>
              {ext.problems.map((p) => (
                <div key={p} className="error-text ext-meta">
                  {p}
                </div>
              ))}
              <div className="ext-actions">
                {kind === "themes" && ext.themeNames.length > 0 && (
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
          {query ? "Results" : `Popular ${k.noun}`}
          <span className="muted ext-source">Open VSX</span>
        </div>
        {error && <div className="sidebar-empty error-text">{error}</div>}
        {!error && !busy && results.length === 0 && <div className="sidebar-empty">No {k.noun} found.</div>}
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
