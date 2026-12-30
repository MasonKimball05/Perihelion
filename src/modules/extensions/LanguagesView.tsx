// Extensions → Languages: language servers from VS Code extensions (Open VSX)
// or already on this Mac. The catalog itself lives in Rust
// (src-tauri/src/language_servers.rs); this lists it with install state.

import { useState } from "react";
import { getCatalog, installServer, loadCatalog, removeServer, useCatalog } from "../../lsp/catalog";
import type { CatalogEntry } from "../../lsp/servers";
import { lspManager } from "../../lsp/manager";
import { getState, runInTerminal, toast, useStore } from "../../store";
import { languageFor } from "../../editor/languages";

const LANGUAGE_NAMES: Record<string, string> = {
  python: "Python", rust: "Rust", yaml: "YAML", svelte: "Svelte", html: "HTML", css: "CSS", c: "C", cpp: "C++", go: "Go",
  typescript: "TypeScript", typescriptreact: "TSX", javascript: "JavaScript", javascriptreact: "JSX",
};
const languageNames = (ids: string[]) => ids.map((l) => LANGUAGE_NAMES[l] ?? l).join(", ");

export async function installWithFeedback(entry: CatalogEntry) {
  toast(`Installing ${entry.label}…`);
  try {
    await installServer(entry.id);
    const now = getCatalog().find((c) => c.id === entry.id);
    if (now?.available) toast(`${entry.label} ${now.installedVersion} is installed and running for ${languageNames(entry.languages)} files.`);
    else toast(`${entry.label} is installed, but can't run yet: ${now?.problem ?? "unknown problem"}`, "error");
  } catch (e) {
    toast(`Couldn't install ${entry.label}: ${e}`, "error");
  }
}

/** Runs a system install command in a terminal, then re-checks once it's had time. */
function installInTerminal(entry: CatalogEntry) {
  runInTerminal(entry.installCommand!);
  toast(`Running the ${entry.label} install in a terminal. Perihelion picks it up when you come back to this window.`);
}

/**
 * The first time you open a file whose language has no server, suggest one.
 * Once per server, ever (remembered in localStorage).
 */
export function recommendFor(languageId: string, force = false) {
  if (!force && (!getState().root || lspManager.configsFor(languageId).length)) return;
  const entry = getCatalog().find((c) => c.languages.includes(languageId) && !c.available && !c.experimental);
  if (!entry) {
    if (force) {
      const running = lspManager.configsFor(languageId);
      toast(running.length ? `Already running: ${running.map((c) => c.label).join(", ")}` : "Perihelion's catalog has no language server for this file type yet.");
    }
    return;
  }
  const key = `perihelion.recommended.${entry.id}`;
  if (!force) {
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, "1");
    } catch {
      return; // no storage: don't risk nagging every time
    }
  }
  const name = LANGUAGE_NAMES[languageId] ?? languageId;
  if (entry.source === "openvsx") {
    toast(`Install ${entry.label} for ${name} errors and completion?`, "info", { label: "Install", run: () => installWithFeedback(entry) });
  } else if (entry.installCommand) {
    toast(`${entry.label} adds ${name} errors and completion. Install it with ${entry.installCommand}?`, "info", {
      label: "Run in terminal",
      run: () => installInTerminal(entry),
    });
  }
}

export function LanguagesView() {
  const catalog = useCatalog();
  const userServers = useStore((s) => s.settings.languageServers);
  const activeLang = useStore((s) => {
    const t = s.tabs.find((x) => x.id === s.active);
    return t?.kind === "file" ? languageFor(t.path).id : null;
  });
  const [working, setWorking] = useState<string | null>(null);

  const run = async (id: string, f: () => Promise<void>) => {
    setWorking(id);
    try {
      await f();
    } finally {
      setWorking(null);
    }
  };

  // The current file's language first, then the rest in catalog order.
  const sorted = [...catalog].sort((a, b) => Number(b.languages.includes(activeLang ?? "")) - Number(a.languages.includes(activeLang ?? "")));

  return (
    <div className="lang-list">
      <p className="lang-intro muted">
        Language servers give Perihelion errors, completion and go-to-definition. Perihelion extracts only the server from each extension and never runs extension code.
      </p>
      {sorted.map((e) => {
        const off = e.id in userServers && userServers[e.id] === null;
        const status = off
          ? "Turned off in settings.json"
          : e.available
            ? e.source === "openvsx"
              ? `Installed, ${e.installedVersion}`
              : "Found on this Mac"
            : e.problem && (e.installedVersion || e.source === "system")
              ? e.problem
              : null;
        return (
          <div key={e.id} className={`ext-item ${e.available && !off ? "lang-on" : ""}`}>
            <div className="ext-title">
              <span className="ext-name">{e.label}</span>
              {e.experimental && <span className="lang-tag">Experimental</span>}
            </div>
            <div className="muted ext-meta">{languageNames(e.languages)}</div>
            <div className="ext-desc">{e.description}</div>
            {status && <div className={`ext-meta lang-status ${e.available && !off ? "ok" : "muted"}`}>{status}</div>}
            <div className="ext-actions">
              {e.source === "openvsx" && !e.installedVersion && (
                <button className="ext-install" disabled={working !== null} onClick={() => run(e.id, () => installWithFeedback(e))}>
                  {working === e.id ? "Installing…" : "Install"}
                </button>
              )}
              {e.source === "openvsx" && e.installedVersion && (
                <>
                  <button className="link" disabled={working !== null} onClick={() => run(e.id, () => installWithFeedback(e))}>
                    {working === e.id ? "Updating…" : "Update"}
                  </button>
                  <button
                    className="link ext-remove"
                    disabled={working !== null}
                    onClick={() =>
                      run(e.id, async () => {
                        await removeServer(e);
                        toast(`Removed ${e.label}`);
                      })
                    }
                  >
                    Remove
                  </button>
                </>
              )}
              {e.source === "system" && !e.available && e.installCommand && (
                <button className="ext-install" onClick={() => installInTerminal(e)} title={e.installCommand}>
                  Install in terminal
                </button>
              )}
              {e.extension && (
                <span className="muted lang-source" title="Downloaded from open-vsx.org">
                  {e.extension}
                </span>
              )}
              {e.source === "system" && !e.available && e.installCommand && <code className="lang-cmd">{e.installCommand}</code>}
            </div>
          </div>
        );
      })}
      <div className="lang-footer">
        <button className="link" onClick={() => loadCatalog().then(() => toast("Checked for language servers"))}>
          Check again
        </button>
      </div>
    </div>
  );
}
