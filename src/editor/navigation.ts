// Go Back and Go Forward: remembers where you've been, in this window and
// folder. A place counts once you've stayed a moment, so stepping through a
// list that previews each item leaves nothing behind.

import * as api from "../api";
import { isImage } from "./imageFiles";
import { getState, subscribe, toast } from "../store";
import { openFile } from "../workspace";
import { drop, near, NO_PLACES, step, visit, type Place, type Places } from "./places";
import { editors, onCursorMoved } from "./registry";
import { isUntitled } from "./untitled";

const SETTLE_MS = 300;

let places: Places = NO_PLACES;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Where Go Back is on its way to: the cursor passes other places while a file opens. */
let going: { to: Place; until: number } | null = null;

function here(): Place | null {
  const s = getState();
  const t = s.tabs.find((x) => x.id === s.active);
  if (t?.kind !== "file") return null;
  const state = editors.get(t.id)?.state;
  if (!state) return isImage(t.path) ? { path: t.path, line: 1, col: 1 } : null;
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  return { path: t.path, line: line.number, col: head - line.from + 1 };
}

function record() {
  clearTimeout(timer);
  timer = undefined;
  const now = here();
  if (!now) return;
  if (going) {
    if (!near(going.to, now) && Date.now() < going.until) return;
    going = null;
  }
  places = visit(places, now);
}

function moved() {
  const now = here();
  const at = places.list[places.at];
  if (now && at && near(at, now)) return record();
  clearTimeout(timer);
  timer = setTimeout(() => (getState().palette ? moved() : record()), SETTLE_MS);
}

export async function goPlace(by: 1 | -1) {
  if (timer) record(); // you jumped a moment ago: that's a place to come back to
  // From a tab that isn't a file (Settings, a diff), back is the file you came from.
  const last = by < 0 && !here() && places.at >= 0;
  for (let next = last ? places : step(places, by); next && next.at >= 0; next = step(places, by)) {
    const to = next.list[next.at];
    const open = getState().tabs.some((t) => t.kind === "file" && t.path === to.path);
    // A file that has gone since is passed over.
    if (!open && (isUntitled(to.path) || !(isImage(to.path) || (await api.readFile(to.path).then(() => true, () => false))))) {
      places = drop(places, next.at);
      continue;
    }
    places = next;
    going = { to, until: Date.now() + 2000 };
    return openFile(to.path, { line: to.line, col: to.col }, { preview: !open });
  }
  toast(by < 0 ? "There's nowhere further back." : "There's nowhere further forward.");
}

/** Files moved: their places move with them. */
export function movePlaces(where: (path: string) => string) {
  places = { ...places, list: places.list.map((p) => ({ ...p, path: where(p.path) })) };
}

/** Call once at startup. */
export function installNavigation() {
  onCursorMoved((id) => id === getState().active && moved());
  // The back and forward buttons on the side of a mouse.
  window.addEventListener("mouseup", (e) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    void goPlace(e.button === 3 ? -1 : 1);
  });
  let { active, root } = getState();
  subscribe(() => {
    const s = getState();
    if (s.root !== root) {
      root = s.root;
      places = NO_PLACES;
      going = null;
    }
    if (s.active === active) return;
    active = s.active;
    moved();
  });
}
