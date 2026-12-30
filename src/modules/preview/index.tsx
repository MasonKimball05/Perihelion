// The Preview module: a browser for your local dev server, docked right of
// the editor. Pick an element on the page and Perihelion opens the template line
// that produced it; save a file and the page reloads (CSS swaps in place).
//
// How the page is isolated from Perihelion: src-tauri/src/preview.rs and
// docs/WALKTHROUGH.md ("The Preview"). The pieces here:
//
//   state.ts         the pane's state and the Rust commands
//   PreviewPane.tsx  the pane: toolbar, the box the native webview sits over, console
//   locate.ts        element → ranked source lines (pure, tested)
//   url.ts           which URLs may load, spotting dev servers in terminal output
//   controller.ts    opening pages, messages from the page, locating, live reload
//   this file        registers the pane, commands and status item

import { listen } from "@tauri-apps/api/event";
import { registerCommand, withKey } from "../../commands";
import { registerSidePane, registerStatusItem, type PerihelionModule } from "../../moduleApi";
import { getState, subscribe, toast } from "../../store";
import { bridge, persist, preview, setPreview, subscribePreview, usePreview } from "./state";
import { onMessage, openPreview, reload, setPicking, showMatches, togglePreview, watchSaves, watchTerminals } from "./controller";
import { PreviewPane, PreviewIcon } from "./PreviewPane";

// ---------------- the module ----------------

function PreviewStatus() {
  const open = usePreview((s) => s.open);
  const errors = usePreview((s) => s.unseenErrors);
  return (
    <button className={`status-item preview-status ${open ? "on" : ""}`} title={withKey("Toggle Preview", "preview.toggle")} onClick={togglePreview}>
      <PreviewIcon name="globe" size={12} />
      Preview
      {errors > 0 && <span className="preview-badge">{errors}</span>}
    </button>
  );
}

export const previewModule: PerihelionModule = {
  id: "preview",
  name: "Preview",
  description: "A browser for your local dev server: live reload, and click an element to open its template.",
  activate() {
    registerSidePane({ id: "preview", order: 10, component: PreviewPane });
    registerStatusItem({ id: "preview", align: "right", order: 5, component: PreviewStatus });
    registerCommand({ id: "preview.toggle", category: "Preview", title: "Toggle Preview", key: "Mod-Alt-p", run: togglePreview });
    registerCommand({
      id: "preview.open",
      category: "Preview",
      title: "Open URL…",
      run: () => {
        setPreview((s) => ({ open: true, focusAddress: s.focusAddress + 1 }));
      },
    });
    registerCommand({
      id: "preview.pick",
      category: "Preview",
      title: "Select an Element to Locate in Code",
      key: "Mod-Shift-c",
      run: () => {
        if (!preview().open) return openPreview();
        setPicking(!preview().picking);
      },
    });
    registerCommand({ id: "preview.matches", category: "Preview", title: "Show Source Matches for the Picked Element", run: showMatches });
    registerCommand({ id: "preview.reload", category: "Preview", title: "Reload", run: reload });
    registerCommand({ id: "preview.devtools", category: "Preview", title: "Open Web Inspector", run: () => void bridge.control("devtools").catch((e) => toast(String(e), "error")) });
    registerCommand({
      id: "preview.autoReload",
      category: "Preview",
      title: "Toggle Reload on Save",
      run: () => {
        setPreview((s) => ({ autoReload: !s.autoReload }));
        toast(preview().autoReload ? "The preview reloads when you save." : "Reload on save is off.");
      },
    });
    registerCommand({
      id: "preview.console",
      category: "Preview",
      title: "Toggle Console",
      run: () => setPreview((s) => ({ open: true, drawer: s.drawer === "console" ? null : "console", unseenErrors: 0 })),
    });

    // A reload of Perihelion's page leaves the old preview webview behind: close it.
    bridge.control("close").catch(() => {});
    listen<{ kind: string; data: unknown; trusted: boolean }>("preview-message", (e) => {
      try {
        onMessage(String(e.payload.kind), e.payload.data, e.payload.trusted === true);
      } catch (err) {
        console.error("preview message", err);
      }
    });
    watchSaves();
    watchTerminals();
    // A new folder means a different server, probably.
    let root = getState().root;
    subscribe(() => {
      if (getState().root !== root) {
        root = getState().root;
        setPreview({ suggested: null, matches: null });
      }
    });
    // Remember the device and reload-on-save choices.
    let { device, autoReload } = preview();
    subscribePreview(() => {
      const s = preview();
      if (s.device !== device) persist("device", (device = s.device));
      if (s.autoReload !== autoReload) persist("autoReload", (autoReload = s.autoReload));
    });
  },
};
