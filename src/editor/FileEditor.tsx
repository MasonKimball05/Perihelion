// One file tab's editor. Mounts a CodeMirror view once, keeps it alive while
// the tab exists (hidden when another tab is active), and tears it down when
// the tab closes.

import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import * as api from "../api";
import { getState, update, type Tab } from "../store";
import { editors, revealPosition } from "./registry";
import { baseExtensions } from "./setup";
import { languageFor } from "./languages";
import { lspExtension } from "../lsp/extension";
import { conflictResolver } from "../modules/scm/conflictEditor";
import { pendingReveal, saveTab, setTab } from "../workspace";

type FileTab = Extract<Tab, { kind: "file" }>;

export function FileEditor({ tab, active }: { tab: FileTab; active: boolean }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let view: EditorView | null = null;
    let cancelled = false;
    api
      .readFile(tab.path)
      .then((file) => {
        if (cancelled || !host.current) return;
        const lang = languageFor(tab.path);
        view = new EditorView({
          parent: host.current,
          state: EditorState.create({
            doc: file.text,
            extensions: [
              baseExtensions(getState().settings, file.readOnly),
              lang.support(),
              lspExtension(tab.path, lang.id),
              conflictResolver(tab.path),
              EditorView.updateListener.of((u) => {
                if (u.docChanged) setTab(tab.id, { dirty: true });
                if (u.selectionSet || u.docChanged) {
                  const head = u.state.selection.main.head;
                  const line = u.state.doc.lineAt(head);
                  update({ cursor: { line: line.number, col: head - line.from + 1 } });
                }
              }),
              // With autoSave "onFocusChange", leaving the editor saves it.
              EditorView.domEventHandlers({
                blur: () => {
                  const t = getState().tabs.find((x) => x.id === tab.id);
                  if (getState().settings.autoSave === "onFocusChange" && t?.kind === "file" && t.dirty) saveTab(tab.id);
                },
              }),
            ],
          }),
        });
        editors.set(tab.id, view);
        if (file.readOnly) setTab(tab.id, { readOnly: true, note: file.note ?? undefined });
        const reveal = pendingReveal.get(tab.id);
        pendingReveal.delete(tab.id);
        if (reveal) revealPosition(tab.id, reveal);
        else if (getState().active === tab.id) view.focus();
      })
      .catch((e) => setTab(tab.id, { readOnly: true, note: `Couldn't open: ${e}` }));
    return () => {
      cancelled = true;
      editors.delete(tab.id);
      view?.destroy();
    };
    // The editor is created once per tab; later changes flow through the view itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id]);

  // Focus the editor when its tab becomes active.
  useEffect(() => {
    if (active) {
      const v = editors.get(tab.id);
      if (v) {
        v.focus();
        const head = v.state.selection.main.head;
        const line = v.state.doc.lineAt(head);
        update({ cursor: { line: line.number, col: head - line.from + 1 } });
      }
    }
  }, [active, tab.id]);

  return (
    <div className="file-editor" style={{ display: active ? "flex" : "none" }}>
      {tab.note && <div className="editor-note">{tab.note}</div>}
      <div className="cm-host" ref={host} />
    </div>
  );
}
