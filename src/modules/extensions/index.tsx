// The Extensions module: install VS Code colour themes from Open VSX.
//
// Only declarative content is supported, and Perihelion never runs extension code:
// Rust (src-tauri/src/extensions.rs) downloads the .vsix and copies out just
// the theme JSON; convert.ts maps it onto Perihelion's ThemeColors. Installed
// themes show up in ⌘⇧P → "Color Theme" with the extension's name beside them.
//
// Why Open VSX and not the VS Code Marketplace: the Marketplace's terms only
// allow it to be used from Microsoft's own products.

import { listen } from "@tauri-apps/api/event";
import { registerCommand } from "../../commands";
import { registerSidebarView, type PerihelionModule } from "../../moduleApi";
import { update } from "../../store";
import { ICONS } from "../../ui/Icon";
import { ExtensionsView, focusExtensions } from "./ExtensionsView";
import { loadInstalled } from "./installed";
import { recommendFor } from "./LanguagesView";
import { initCatalog, loadCatalog, onCatalogChange } from "../../lsp/catalog";
import { lspManager } from "../../lsp/manager";
import { getState, subscribe } from "../../store";
import { languageFor } from "../../editor/languages";
import { pathOnDisk } from "../../editor/untitled";

export const extensionsModule: PerihelionModule = {
  id: "extensions",
  name: "Extensions",
  description: "Language servers and colour themes from VS Code extensions on Open VSX.",
  async activate() {
    registerSidebarView({ id: "extensions", title: "Extensions", icon: ICONS.extensions, order: 30, component: ExtensionsView });
    registerCommand({
      id: "view.extensions",
      category: "View",
      title: "Show Extensions",
      key: "Mod-Shift-x",
      run: () => {
        update({ sidebar: "extensions", sidebarVisible: true });
        setTimeout(() => focusExtensions.current(), 0);
      },
    });
    registerCommand({
      id: "extensions.suggestServer",
      category: "Extensions",
      title: "Suggest a Language Server for This File",
      run: () => {
        const t = getState().tabs.find((x) => x.id === getState().active);
        if (t?.kind === "file") recommendFor(languageFor(t.path).id, true);
      },
    });
    registerCommand({ id: "extensions.reload", category: "Extensions", title: "Reload Installed Themes", run: loadInstalled });
    // Another window installed or removed one.
    listen("extensions-changed", () => loadInstalled().catch(console.error));
    // Awaited at startup, so a theme from an extension is in place before the
    // first paint and installed language servers exist before files open.
    await Promise.all([loadInstalled().catch((e) => console.error("Couldn't load extensions", e)), initCatalog()]);

    // Language servers: re-wire open files when the catalog or settings change.
    onCatalogChange(() => lspManager.refresh().catch(console.error));
    let servers = getState().settings.languageServers;
    let { lowMemory } = getState().settings;
    let lastFile: string | null = null;
    subscribe(() => {
      const s = getState();
      if (s.settings.languageServers !== servers || s.settings.lowMemory !== lowMemory) {
        ({ languageServers: servers, lowMemory } = s.settings);
        lspManager.refresh().catch(console.error);
      }
      // Suggest a server the first time you open a file in a language without one.
      const t = s.tabs.find((x) => x.id === s.active);
      const file = pathOnDisk(t);
      if (file && file !== lastFile) setTimeout(() => recommendFor(languageFor(file).id), 600);
      lastFile = file;
    });
    // Coming back to Perihelion after installing gopls (say) in a terminal: look again.
    window.addEventListener("focus", () => loadCatalog().catch(() => {}));
  },
};
