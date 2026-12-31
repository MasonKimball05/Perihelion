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
import { cursorMoved, docChanged, editors, fromBackup, revealPosition, syncToOtherViews, viewForPath } from "./registry";
import { baseExtensions, compartments, settingsExtensions } from "./setup";
import { bookmarkMarks } from "./bookmarkMarks";
import { emmetExtension } from "./emmet";
import { fileIndentation, settleIndent } from "./fileIndent";
import { canStick } from "./stickyScroll";
import { signatureHelp } from "../lsp/signature";
import { languageFor } from "./languages";
import { snippetExtension } from "../snippets/store";
import { lspExtension } from "../lsp/extension";
import { conflictResolver } from "../modules/scm/conflictEditor";
import { takeCarried } from "./follow";
import { isUntitled } from "./untitled";
import { pendingReveal, saveTab, setPathTabs, setTab } from "../workspace";
import { editorText } from "../backupText";
import { flushBackups, takeBackup } from "../backup";
import { minimalChange } from "./groups";
import { diskTextOf, keepMine, reloadFromDisk, rememberDiskText } from "./diskSync";
import { forgetTab, recordScroll, restoreScroll, restoreSelection } from "../session";
import { scmEditorExtensions } from "../modules/scm/editorExtensions";
import { inlineCompletion } from "../modules/local-ai/inline";
import { testGutter } from "../modules/tests/gutter";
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
      const nowhere = isUntitled(tab.path); // no server, repository or debugger knows it yet
      return [
        baseExtensions(getState().settings, readOnly),
        fileIndentation(tab.path),
        canStick(lang.id) ? compartments.sticky.of(settingsExtensions(getState().settings).sticky) : [],
        lang.support(),
        nowhere ? [] : [lspExtension(tab.path, lang.id), signatureHelp(tab.path)],
        snippetExtension(tab.path, lang.id),
        nowhere ? [] : [conflictResolver(tab.path), scmEditorExtensions(tab.path)],
        inlineCompletion(),
        emmetExtension(lang.id, () => getState().settings.emmet),
        nowhere ? [] : [debugExtension(tab.path), testGutter(tab.path), bookmarkMarks(tab.path)],
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            const loadedFromDisk = syncToOtherViews(u, tab.path);
            if (!loadedFromDisk) {
              // Unsaved means "differs from the disk": typing and then undoing
              // back to the saved text clears it. Lengths first: cheap.
              // (A file with Windows line endings is longer on disk than in the editor.)
              const saved = diskTextOf(tab.path);
              const same = saved !== undefined && saved.length >= u.state.doc.length && u.state.doc.toString() === editorText(saved);
              setPathTabs(tab.path, same ? { dirty: false } : { dirty: true, preview: false });
            }
            docChanged(tab.path);
          }
          if (u.selectionSet || u.docChanged) {
            if (getState().active === tab.id) reportCursor(u.state);
            cursorMoved(tab.id);
          }
        }),
        EditorView.domEventHandlers({
          // With autoSave "onFocusChange", leaving the editor saves it.
          blur: () => {
            const t = getState().tabs.find((x) => x.id === tab.id);
            if (getState().settings.autoSave === "onFocusChange" && !nowhere && t?.kind === "file" && t.dirty) void saveTab(tab.id, { auto: true });
          },
          scroll: (_e, v) => recordScroll(tab.id, v),
        }),
      ];
    };

    const mount = (state: EditorState, readOnly: boolean, note?: string | null, unsaved?: { text: string; conflict: boolean } | null) => {
      if (cancelled || !host.current) return;
      view = new EditorView({ parent: host.current, state });
      editors.set(tab.id, view);
      const mounted = view;
      void settleIndent(mounted, tab.path, () => editors.get(tab.id) === mounted);
      if (readOnly) setTab(tab.id, { readOnly: true, note: note ?? undefined });
      // Edits from before a crash, as one change on top of the file, so undo goes back to the disk's text.
      const change = unsaved && minimalChange(view.state.doc.toString(), unsaved.text);
      if (change) view.dispatch({ changes: change, annotations: fromBackup.of(true) });
      if (unsaved?.conflict) setPathTabs(tab.path, { changedOnDisk: true });
      const reveal = pendingReveal.get(tab.id);
      pendingReveal.delete(tab.id);
      // An explicit "open at line N" beats where the session left the cursor.
      if (reveal) forgetTab(tab.id);
      else restoreSelection(tab.id, view);
      if (reveal) revealPosition(tab.id, reveal);
      else if (getState().active === tab.id) view.focus();
      // The status bar and the outline still show the last file's line.
      if (getState().active === tab.id) reportCursor(view.state);
      cursorMoved(tab.id);
      if (getState().groups.some((g) => g.active === tab.id)) requestAnimationFrame(() => view && restoreScroll(tab.id, view));
    };

    const moved = parked.get(tab.id);
    parked.delete(tab.id);
    const carried = takeCarried(tab.id, { extensions: extensions(false) });
    const twin = viewForPath(tab.path);
    // Already open in another group: start from that text (unsaved edits included), not the disk's.
    const mountTwin = (twin: EditorView) => {
      mount(EditorState.create({ doc: twin.state.doc, extensions: extensions(twin.state.readOnly) }), twin.state.readOnly);
      const other = getState().tabs.find((t) => t.kind === "file" && t.path === tab.path && t.id !== tab.id);
      if (other?.kind === "file" && other.dirty) setTab(tab.id, { dirty: true });
    };
    if (moved) {
      // Same tab, new group: keep its whole state, history included.
      mount(moved, moved.readOnly);
    } else if (carried) {
      // Its file was renamed or moved: the same text and undo history under the new path.
      mount(carried, false);
      const now = getState().tabs.find((t) => t.id === tab.id);
      if (now?.kind === "file" && now.dirty) {
        docChanged(tab.path);
        void flushBackups(); // the old path's copy has just gone
      }
    } else if (isUntitled(tab.path) && !twin) {
      rememberDiskText(tab.path, ""); // so an empty one has nothing to save
      mount(EditorState.create({ doc: "", extensions: extensions(false) }), false, null, takeBackup(tab.path, undefined));
    } else if (twin) {
      mountTwin(twin);
    } else {
      api
        .readFile(tab.path)
        .then((file) => {
          // Both groups' tabs were opening at once, and the other was first.
          const first = viewForPath(tab.path);
          if (first) return cancelled ? undefined : mountTwin(first);
          if (!file.readOnly) rememberDiskText(tab.path, file.text);
          if (file.encoding) setPathTabs(tab.path, { encoding: file.encoding });
          mount(EditorState.create({ doc: file.text, extensions: extensions(file.readOnly) }), file.readOnly, file.note, file.readOnly ? null : takeBackup(tab.path, file.text));
        })
        .catch((e) => {
          // Deleted since: its unsaved edits are all that's left of it.
          const unsaved = /no such file|not found|cannot find the (file|path)/i.test(String(e)) ? takeBackup(tab.path, undefined) : null;
          if (!unsaved) return setTab(tab.id, { readOnly: true, note: `Couldn't open: ${e}` });
          setTab(tab.id, { deleted: true });
          mount(EditorState.create({ doc: "", extensions: extensions(false) }), false, null, unsaved);
        });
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
