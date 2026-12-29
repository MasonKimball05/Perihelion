// Loom's own updates and release notes, the way Eclipse has them.
//
//   state.ts          where the update stands (src-tauri/src/updates.rs does the work)
//   UpdateTab.tsx     the update page: what's new, and what to do about it
//   notes.ts          the format of RELEASE_NOTES.md
//   ReleaseNotes.tsx  every version's notes, by the part of Loom they're about
//
// docs/RELEASES.md says how a release is made.

import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import { registerCommand } from "../../commands";
import { registerStatusItem, registerTabView, type LoomModule } from "../../moduleApi";
import { saveSession } from "../../session";
import { getState, toast } from "../../store";
import { openView, saveAll } from "../../workspace";
import { ReleaseNotes } from "./ReleaseNotes";
import { act, brief, getUpdates, setUpdates, useUpdates, type Info, type Status } from "./state";
import { UpdateTab } from "./UpdateTab";
import "./updates.css";

const FIRST_CHECK_MS = 20_000;
/** How often each window asks; Rust looks at most every six hours. */
const ASK_MS = 30 * 60_000;

const openUpdate = () => openView("updates.update", "Loom Update");
export const openReleaseNotes = () => openView("updates.notes", "Release Notes");

function UpdateStatus() {
  const text = brief(useUpdates().status);
  if (!text) return null;
  return (
    <button className="status-item" title="Open the update page" onClick={openUpdate}>
      {text}
    </button>
  );
}

const unsaved = () => getState().tabs.flatMap((t) => (t.kind === "file" && t.dirty ? [t.title] : []));

/** Loom is about to restart: save this window's work, or call it off. */
async function readyToClose(): Promise<boolean> {
  const names = [...new Set(unsaved())];
  if (names.length) {
    const what = names.length === 1 ? `${names[0]} has` : `${names.length} files have`;
    const save = await ask(`${what} unsaved changes. Save and restart into the new version?`, { title: "Restart Loom", kind: "warning", okLabel: "Save and restart", cancelLabel: "Not now" });
    if (!save) return false;
    await saveAll();
    // One that couldn't be saved says so itself; Loom stays open.
    if (unsaved().length) return false;
  }
  await saveSession();
  return true;
}

function look() {
  const { check, installOnQuit } = getState().settings.updates;
  if (check) act.check(false, installOnQuit);
}

export const updatesModule: LoomModule = {
  id: "updates",
  name: "Updates",
  description: "New versions of Loom from GitHub, and what's in each one.",
  async activate() {
    registerTabView({ id: "updates.update", component: UpdateTab });
    registerTabView({ id: "updates.notes", component: ReleaseNotes });
    registerStatusItem({ id: "updates", align: "right", order: 1, component: UpdateStatus });
    registerCommand({
      id: "updates.check",
      category: "Loom",
      title: "Check for Updates…",
      run: () => {
        openUpdate();
        act.check(true);
      },
    });
    registerCommand({ id: "updates.releaseNotes", category: "Loom", title: "Release Notes", run: openReleaseNotes });

    const me = getCurrentWindow().label;
    void listen<Status>("updates", (e) => setUpdates({ status: e.payload }));
    void listen<string>("update-offer", (e) => {
      if (e.payload === me) toast(`Loom ${getUpdates().status.found?.version ?? ""} is out.`, "info", { label: "See What's New", run: openUpdate });
    });
    void listen<string>("update-ready", (e) => {
      if (e.payload === me) toast(`Loom ${getUpdates().status.found?.version ?? ""} goes in when you quit.`, "info", { label: "Restart Now", run: act.restart });
    });
    void listen("update-closing", async () => act.closing(await readyToClose().catch(() => false)));

    const info = await invoke<Info & { status: Status }>("update_info").catch(() => null);
    if (!info) return;
    setUpdates({ info, status: info.status });
    if (info.updated) toast(`Updated to Loom ${info.version}.`, "info", { label: "What's New", run: openReleaseNotes });
    setTimeout(look, FIRST_CHECK_MS);
    setInterval(look, ASK_MS);
  },
};
