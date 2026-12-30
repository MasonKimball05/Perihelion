// Writing a setting from the Settings screen: edit just that key in
// ~/.perihelion/settings.json (comments and layout survive, see jsonc.ts), reload
// it here so the change applies at once, and tell every other window.

import * as api from "../../api";
import { setSettingInText, SETTINGS_TEMPLATE } from "../../settings";
import { toast } from "../../store";
import { broadcastSettingsChanged, loadSettings, settingsPath } from "../../workspace";

let queue: Promise<void> = Promise.resolve();

/**
 * Sets `path` to `value` in settings.json; `undefined` removes the key, so the
 * default applies again. Writes run one at a time, in order, so quick changes
 * (a number typed digit by digit) can't overwrite each other.
 */
export function writeSetting(path: string[], value: unknown): Promise<void> {
  const run = async () => {
    const file = settingsPath();
    let text: string;
    try {
      text = (await api.readFile(file)).text;
    } catch {
      text = SETTINGS_TEMPLATE;
    }
    let next: string;
    try {
      next = setSettingInText(text, path, value);
    } catch (e) {
      toast(`Couldn't change ${path.join(".")}: ${e instanceof Error ? e.message : e}. Fix settings.json first.`, "error");
      return;
    }
    if (next === text) return;
    try {
      await api.writeFile(file, next);
    } catch (e) {
      toast(`Couldn't save settings.json: ${e}`, "error");
      return;
    }
    await loadSettings();
    await broadcastSettingsChanged();
  };
  queue = queue.then(run, run);
  return queue;
}
