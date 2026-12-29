// One file tab's editor. Mounts a CodeMirror view once, keeps it alive while
// the tab exists (hidden when another tab is active), and tears it down when
// the tab closes.
//
// A file open in two editor groups has two tabs and two views; edits in one
// are replayed into the other (registry.ts), so they're one document. Moving a
// tab to another group re-mounts it there, and its EditorState (text, undo
// history, selection) moves with it.

import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import * as api from "../api";
import { getState, update, type Tab } from "../store";
import { docChanged, editors, revealPosition, syncToOtherViews, viewForPath } from "./registry";
import { baseExtensions, compartments, settingsExtensions } from "./setup";
import { canStick } from "./stickyScroll";
import { signatureHelp } from "../lsp/signature";
import { languageFor } from "./languages";
import { snippetExtension } from "../snippets/store";
import { lspExtension } from "../lsp/extension";
import { conflictResolver } from "../modules/scm/conflictEditor";
import { pendingReveal, saveTab, setPathTabs, setTab } from "../workspace";
import { diskTextOf, keepMine, reloadFromDisk, rememberDiskText } from "./diskSync";
import { forgetTab, recordScroll, restoreScroll, restoreSelection } from "../session";
import { scmEditorExtensions } from "../modules/scm/editorExtensions";
import { inlineCompletion } from "../modules/local-ai/inline";
import { debugExtension } from "../debug/editorBreakpoints";

type FileTab = Extract<Tab, { kind: "file" }>;

/** States of tabs being moved between groups: unmounted in one, about to mount in the other. */
const parked = new Map<string, EditorState>();

function reportCursor(state: EditorState) {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  update({ cursor: { line: line.number, col: head - line.from + 1 } });
}

export function FileEditor({ tab, active, focused = true }: { tab: FileTab; active: boolean; focused?: boolean }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let view: EditorView | null = null;
    let cancelled = false;

    const extensions = (readOnly: boolean) => {
      const lang = languageFor(tab.path);
      return [
        baseExtensions(getState().settings, readOnly),
        canStick(lang.id) ? compartments.sticky.of(settingsExtensions(getState().settings).sticky) : [],
        lang.support(),
        lspExtension(tab.path, lang.id),
        signatureHelp(tab.path),
        snippetExtension(tab.path, lang.id),
        conflictResolver(tab.path),
        scmEditorExtensions(tab.path),
        inlineCompletion(),
        debugExtension(tab.path),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            const loadedFromDisk = syncToOtherViews(u, tab.path);
            if (!loadedFromDisk) {
              // Unsaved means "differs from the disk": typing and then undoing
              // back to the saved text clears it. Lengths first: cheap.
              const saved = diskTextOf(tab.path);
              const same = saved !== undefined && saved.length === u.state.doc.length && u.state.doc.toString() === saved;
              setPathTabs(tab.path, same ? { dirty: false } : { dirty: true, preview: false });
            }
            docChanged(tab.path);
          }
          if ((u.selectionSet || u.docChanged) && getState().active === tab.id) reportCursor(u.state);
        }),
        EditorView.domEventHandlers({
          // With autoSave "onFocusChange", leaving the editor saves it.
          blur: () => {
            const t = getState().tabs.find((x) => x.id === tab.id);
            if (getState().settings.autoSave === "onFocusChange" && t?.kind === "file" && t.dirty) saveTab(tab.id);
          },
          scroll: (_e, v) => recordScroll(tab.id, v),
        }),
      ];
    };

    const mount = (state: EditorState, readOnly: boolean, note?: string | null) => {
      if (cancelled || !host.current) return;
      view = new EditorView({ parent: host.current, state });
      editors.set(tab.id, view);
      if (readOnly) setTab(tab.id, { readOnly: true, note: note ?? undefined });
      const reveal = pendingReveal.get(tab.id);
      pendingReveal.delete(tab.id);
      // An explicit "open at line N" beats where the session left the cursor.
      if (reveal) forgetTab(tab.id);
      else restoreSelection(tab.id, view);
      if (reveal) revealPosition(tab.id, reveal);
      else if (getState().active === tab.id) view.focus();
      // The status bar and the outline still show the last file's line.
      if (getState().active === tab.id) reportCursor(view.state);
      if (getState().groups.some((g) => g.active === tab.id)) requestAnimationFrame(() => view && restoreScroll(tab.id, view));
    };

    const moved = parked.get(tab.id);
    parked.delete(tab.id);
    const twin = viewForPath(tab.path);
    if (moved) {
      // Same tab, new group: keep its whole state, history included.
      mount(moved, moved.readOnly);
    } else if (twin) {
      // Already open in another group: start from that text (unsaved edits included), not the disk's.
      mount(EditorState.create({ doc: twin.state.doc, extensions: extensions(twin.state.readOnly) }), twin.state.readOnly);
      const other = getState().tabs.find((t) => t.kind === "file" && t.path === tab.path && t.id !== tab.id);
      if (other?.kind === "file" && other.dirty) setTab(tab.id, { dirty: true });
    } else {
      api
        .readFile(tab.path)
        .then((file) => {
          if (!file.readOnly) rememberDiskText(tab.path, file.text);
          mount(EditorState.create({ doc: file.text, extensions: extensions(file.readOnly) }), file.readOnly, file.note);
        })
        .catch((e) => setTab(tab.id, { readOnly: true, note: `Couldn't open: ${e}` }));
    }
    return () => {
      cancelled = true;
      editors.delete(tab.id);
      if (view && getState().tabs.some((t) => t.id === tab.id)) parked.set(tab.id, view.state);
      else forgetTab(tab.id);
      view?.destroy();
    };
    // The editor is created once per tab; later changes flow through the view itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id]);

  // When its tab comes to the front: scroll back to where a restored session was,
  // and take the keyboard if its group is the focused one.
  useEffect(() => {
    const v = editors.get(tab.id);
    if (!active || !v) return;
    requestAnimationFrame(() => restoreScroll(tab.id, v));
    if (focused) {
      v.focus();
      reportCursor(v.state);
    }
  }, [active, focused, tab.id]);

  return (
    <div className="file-editor" style={{ display: active ? "flex" : "none" }}>
      {tab.note && <div className="editor-note">{tab.note}</div>}
      {tab.changedOnDisk && (
        <div className="editor-note disk-changed" role="alert">
          <span>This file changed on disk, and you have unsaved edits.</span>
          <button onClick={() => reloadFromDisk(tab.path)}>Reload (discard my edits)</button>
          <button onClick={() => keepMine(tab.path)}>Keep mine</button>
        </div>
      )}
      {tab.deleted && !tab.changedOnDisk && (
        <div className="editor-note disk-deleted">This file was deleted on disk. Saving will create it again.</div>
      )}
      <div className="cm-host" ref={host} />
    </div>
  );
}
