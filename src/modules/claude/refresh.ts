// After Claude Code edits files, show the edits: re-read the explorer and
// git status (Source Control lists the changed files as usual), and reload
// open tabs whose file changed on disk, unless they have unsaved edits.
//
// Runs when Claude goes quiet after working, when its view loses focus, and
// when it exits. A file watcher (fs-changed events) makes this mostly
// redundant; it stays as a cheap catch-all.

import { EditorSelection } from "@codemirror/state";
import * as api from "../../api";
import { getState } from "../../store";
import { editors } from "../../editor/registry";
import { bumpFs, setTab } from "../../workspace";

let pending: Promise<void> | null = null;

export function refreshAfterClaude(): Promise<void> {
  pending ??= reload().finally(() => (pending = null));
  return pending;
}

async function reload() {
  bumpFs();
  const tabs = getState().tabs.filter((t) => t.kind === "file" && !t.dirty && !t.readOnly);
  await Promise.all(
    tabs.map(async (t) => {
      if (t.kind !== "file") return;
      const view = editors.get(t.id);
      if (!view) return;
      const disk = await api.readFile(t.path).then((f) => f.text, () => null);
      const current = view.state.doc.toString();
      // Re-check dirty: you may have typed while the file was being read.
      const now = getState().tabs.find((x) => x.id === t.id);
      if (disk === null || disk === current || !now || (now.kind === "file" && now.dirty)) return;
      const head = Math.min(view.state.selection.main.head, disk.length);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: disk }, selection: EditorSelection.cursor(head) });
      // Replacing the text marked the tab dirty; it matches the disk again.
      setTab(t.id, { dirty: false });
    }),
  );
}
