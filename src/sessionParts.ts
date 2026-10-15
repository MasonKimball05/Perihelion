// Session parts: a module's own state, saved in the folder's session file next
// to the tabs and terminals, and handed back when the folder opens again.
// The debugger keeps its breakpoints and watch expressions this way.
//
//   registerSessionPart("debug.breakpoints", {
//     save: () => snapshot(),            // anything JSON can hold
//     restore: (value) => load(value),   // undefined: nothing saved for this folder
//   });
//   ...later, when it changes: sessionPartChanged();
//
// Restore runs on every folder open, also when nothing was saved, so a part
// never carries one folder's state into another.

export interface SessionPart {
  save(): unknown;
  restore(value: unknown | undefined, folder: string): void;
}

const parts = new Map<string, SessionPart>();
let onChange: () => void = () => {};

export function registerSessionPart(id: string, part: SessionPart) {
  parts.set(id, part);
}

/** Asks for the session to be saved soon (call after the part's state changes). */
export function sessionPartChanged() {
  onChange();
}

/** For session.ts: everything to write. Parts that return undefined are left out. */
export function snapshotParts(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [id, p] of parts) {
    try {
      const v = p.save();
      if (v !== undefined) out[id] = v;
    } catch (e) {
      console.warn(`Session part ${id} couldn't save: ${e}`);
    }
  }
  return out;
}

/** For session.ts: hands each part what was saved for it (or undefined). */
export function restoreParts(saved: Record<string, unknown> | undefined, folder: string) {
  for (const [id, p] of parts) {
    try {
      p.restore(saved?.[id], folder);
    } catch (e) {
      console.warn(`Session part ${id} couldn't restore: ${e}`);
    }
  }
}

/** For session.ts: what to do when a part changes. */
export function onSessionPartChange(f: () => void) {
  onChange = f;
}
