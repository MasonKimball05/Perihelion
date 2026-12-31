// The Settings module: a graphical editor for ~/.perihelion/settings.json, opened
// as an editor tab with ⌘, (like VS Code's Settings UI). settings.json stays
// the source of truth: each control rewrites only its own key and keeps your
// comments. "Open Settings (JSON)" still opens the file itself.
//
// Core registers "preferences.settings" too, opening the JSON; this module
// replaces it, so switching this module off brings the plain file back on ⌘,.

import { registerCommand } from "../../commands";
import { registerTabView, type PerihelionModule } from "../../moduleApi";
import { getState } from "../../store";
import { openView } from "../../workspace";
import { onRecordKey, rememberStartupModules, revealSection, SettingsView } from "./SettingsView";
import type { SectionId } from "./schema";
import "./settings-ui.css";
import { displayBinding } from "../../keys";

function openSettings(section?: SectionId, query?: string) {
  openView("settings", "Settings");
  if (section) revealSection(section, query);
}

export const settingsUiModule: PerihelionModule = {
  id: "settings-ui",
  name: "Settings",
  description: `The Settings screen (${displayBinding("Mod-,")}): themes, fonts, editor options, shortcuts, language servers and modules.`,
  activate() {
    rememberStartupModules(getState().settings.disabledModules);
    registerTabView({ id: "settings", component: ({ active }) => <SettingsView active={active} /> });
    registerCommand({ id: "preferences.settings", category: "Preferences", title: "Open Settings", key: "Mod-,", run: () => openSettings() });
    registerCommand({
      id: "preferences.keyboardShortcuts",
      category: "Preferences",
      title: "Open Keyboard Shortcuts",
      run: () => openSettings("keyboard"),
    });
    registerCommand({
      id: "preferences.localAi",
      category: "Preferences",
      title: "Open Local AI Settings (what waits for Apply)",
      run: () => openSettings("localAi"),
    });
    registerCommand({
      id: "preferences.languageServers",
      category: "Preferences",
      title: "Open Language Server Settings",
      run: () => openSettings("languages"),
    });
    registerCommand({ id: "preferences.memory", category: "Preferences", title: "Open Memory Settings", run: () => openSettings("editor", "memory") });
    // Must be added before App installs the global key handler (it is: modules
    // activate first), so that while a shortcut is being recorded the key
    // reaches the recorder instead of running a command.
    window.addEventListener("keydown", onRecordKey, true);
  },
};
