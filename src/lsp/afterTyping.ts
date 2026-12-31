// For what a language server says about a whole file (colors, inline hints):
// asks when the file opens, again once typing pauses, and when a server
// starts, has read more of the project, or a setting changes.

import type { Extension } from "@codemirror/state";
import { ViewPlugin, type EditorView } from "@codemirror/view";
import { getState, subscribe } from "../store";
import type { Settings } from "../settings";
import { lspManager, type Refresh } from "./manager";

/**
 * `load` gets the editor and a check that its answer is still wanted: false
 * once you've typed since, or a newer question is on its way.
 */
export function afterTyping(kind: Refresh, setting: (s: Settings) => unknown, load: (view: EditorView, wanted: () => boolean) => Promise<void>): Extension {
  return ViewPlugin.define((view) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    let gone = false;
    const soon = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (lspManager.resting) return; // keep what's there: a server that's back asks for this again
        const id = ++asked;
        const doc = view.state.doc;
        load(view, () => !gone && id === asked && view.state.doc === doc).catch(() => {});
      }, ms);
    };
    soon(200);
    let { lsp } = getState();
    let on = setting(getState().settings);
    const stop = subscribe(() => {
      const s = getState();
      if (s.lsp === lsp && setting(s.settings) === on) return;
      lsp = s.lsp;
      on = setting(s.settings);
      soon(200);
    });
    const stopRefresh = lspManager.onRefresh(kind, () => soon(200));
    return {
      update(u) {
        if (u.docChanged) soon(400);
      },
      destroy() {
        gone = true;
        clearTimeout(timer);
        stop();
        stopRefresh();
      },
    };
  });
}
