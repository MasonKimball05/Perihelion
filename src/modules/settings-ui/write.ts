// Writing a setting from the Settings screen: edit just that key in
// ~/.perihelion/settings.json (comments and layout survive, see jsonc.ts), reload
// it here so the change applies at once, and tell every other window.

import * as api from "../../api";
import { setSettingInText, SETTINGS_TEMPLATE } from "../../settings";
import { toast } from "../../store";
import { broadcastSettingsChanged, loadSettings, settingsPath } from "../../workspace";

let queue: Promise<unknown> = Promise.resolve();

/** What a change did to the file, to undo it with putBack. */
export interface Change {
  before: string;
  after: string;
}

/**
 * Sets `path` to `value` in settings.json; `undefined` removes the key, so the
 * default applies again. Writes run one at a time, in order, so quick changes
 * (a number typed digit by digit) can't overwrite each other.
 */
export const writeSetting = async (path: string[], value: unknown): Promise<void> => void (await writeSettings([[path, value]]));

/** Several at once. Null if nothing changed, or it couldn't (it says so). */
export function writeSettings(changes: [path: string[], value: unknown][]): Promise<Change | null> {
  return inTurn(async () => {
    const file = settingsPath();
    let text: string;
    try {
      text = (await api.readFile(file)).text;
    } catch {
      text = SETTINGS_TEMPLATE;
    }
    let next = text;
    for (const [path, value] of changes) {
      try {
        next = setSettingInText(next, path, value);
      } catch (e) {
        toast(`Couldn't change ${path.join(".")}: ${e instanceof Error ? e.message : e}. Fix settings.json first.`, "error");
        return null;
      }
    }
    return next !== text && (await save(next)) ? { before: text, after: next } : null;
  });
}

/** Undoes a change, if settings.json hasn't changed since. */
export function putBack(c: Change): Promise<boolean> {
  return inTurn(async () => {
    const now = await api.readFile(settingsPath()).then((f) => f.text, () => null);
    return now === c.after && save(c.before);
  });
}

async function save(text: string): Promise<boolean> {
  try {
    await api.writeFile(settingsPath(), text);
  } catch (e) {
    toast(`Couldn't save settings.json: ${e}`, "error");
    return false;
  }
  await loadSettings();
  await broadcastSettingsChanged();
  return true;
}

function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const mine = queue.then(run, run);
  queue = mine;
  return mine;
}
