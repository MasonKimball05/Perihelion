// Inline hints: the names of the parameters you're passing and the types the
// language server worked out, in small text between the code. They aren't part
// of the file. The reading is in hints.ts.

import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { getState } from "../store";
import { afterTyping } from "./afterTyping";
import { readHints, type Hint, type LspHint } from "./hints";
import { lspManager } from "./manager";
import { fromLsp, toLsp } from "./positions";

/** Bigger files go without: every hint comes again after each change. */
const MOST = 400_000;

class HintWidget extends WidgetType {
  constructor(readonly hint: Hint) {
    super();
  }
  eq(o: HintWidget) {
    return o.hint.full === this.hint.full;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-inlay-hint";
    el.textContent = this.hint.text;
    if (this.hint.text !== this.hint.full) el.title = this.hint.full.trim();
    el.setAttribute("aria-hidden", "true"); // not the file's text
    return el;
  }
  ignoreEvent() {
    return false; // a click puts the cursor beside it
  }
}

const setHints = StateEffect.define<DecorationSet>();
const hints = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setHints)) return e.value;
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function inlayHints(path: string): Extension {
  const load = async (view: EditorView, wanted: () => boolean) => {
    const show = getState().settings.inlayHints;
    const { doc } = view.state;
    const clear = () => void (wanted() && view.state.field(hints).size && view.dispatch({ effects: setHints.of(Decoration.none) }));
    if (show === "off" || doc.length > MOST) return clear();
    const [server] = await lspManager.handles(path, "inlayHintProvider");
    if (!server) return clear();
    const range = { start: { line: 0, character: 0 }, end: toLsp(doc, doc.length) };
    const answer = await server.request<LspHint[] | null>("textDocument/inlayHint", { range });
    if (!wanted()) return;
    const list = readHints(answer ?? [], show).map((h) => Decoration.widget({ widget: new HintWidget(h), side: h.before ? -1 : 1 }).range(fromLsp(doc, h.position)));
    view.dispatch({ effects: setHints.of(Decoration.set(list, true)) });
  };
  return [hints, afterTyping("inlayHint", (s) => s.inlayHints, load), theme];
}

const theme = EditorView.baseTheme({
  ".cm-inlay-hint": {
    color: "var(--muted)",
    fontSize: "0.86em",
    fontStyle: "normal",
    fontWeight: "normal",
    opacity: "0.8",
    whiteSpace: "pre",
  },
});
