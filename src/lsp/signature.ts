// Parameter hints: while you type a call, the function's signature shows
// above it with the current argument in bold (⇧⌘Space asks for it, Esc hides
// it). It stays until the cursor leaves the call, which the server decides.
//
// parameterRange and pickSignature are pure (signature.test.ts).

import { Facet, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, keymap, showTooltip, ViewPlugin, type Tooltip, type ViewUpdate } from "@codemirror/view";
import { lspManager } from "./manager";
import { renderMarkdown } from "./markdown";
import { toLsp } from "./positions";

type Docs = string | { kind: string; value: string };
export interface SignatureInformation {
  label: string;
  documentation?: Docs;
  parameters?: { label: string | [number, number]; documentation?: Docs }[];
  activeParameter?: number | null;
}
export interface SignatureHelp {
  signatures: SignatureInformation[];
  activeSignature?: number | null;
  activeParameter?: number | null;
}

/** Where parameter `n` is in the label: servers send its offsets, or just its text. */
export function parameterRange(sig: SignatureInformation, n: number): [number, number] | null {
  const params = sig.parameters ?? [];
  if (n < 0 || n >= params.length) return null;
  let from = Math.max(0, sig.label.indexOf("("));
  for (let i = 0; i <= n; i++) {
    const { label } = params[i];
    let range: [number, number];
    if (typeof label === "string") {
      // After the one before it, as a whole word: "a" isn't the one in "name".
      let at = sig.label.indexOf(label, from);
      const inWord = (j: number) => /\w/.test(sig.label[j] ?? "") && /\w/.test(label);
      while (at >= 0 && (inWord(at - 1) || (inWord(at + label.length) && /\w$/.test(label)))) at = sig.label.indexOf(label, at + 1);
      if (at < 0) return null;
      range = [at, at + label.length];
    } else range = label;
    if (i === n) return range;
    from = range[1];
  }
  return null;
}

/** The signature and parameter to show, whatever the server left out. */
export function pickSignature(help: SignatureHelp, chosen?: number): { index: number; parameter: number } {
  const index = Math.min(Math.max(0, chosen ?? help.activeSignature ?? 0), help.signatures.length - 1);
  return { index, parameter: help.signatures[index].activeParameter ?? help.activeParameter ?? 0 };
}

interface Shown {
  help: SignatureHelp;
  pos: number;
  /** The overload you clicked through to. */
  chosen?: number;
}
const show = StateEffect.define<Shown | null>();

const docs = (d: Docs | undefined) => (d === undefined ? "" : typeof d === "string" ? d : d.value).trim();

function card(view: EditorView, s: Shown): HTMLElement {
  const { index, parameter } = pickSignature(s.help, s.chosen);
  const sig = s.help.signatures[index];
  const dom = document.createElement("div");
  dom.className = "cm-signature";
  const line = document.createElement("div");
  line.className = "cm-signature-label";
  const many = s.help.signatures.length;
  if (many > 1) {
    const next = document.createElement("button");
    next.textContent = `${index + 1} of ${many}`;
    next.title = "Show the next way to call this";
    next.onmousedown = (e) => {
      e.preventDefault();
      view.dispatch({ effects: show.of({ ...s, chosen: (index + 1) % many }) });
    };
    line.append(next);
  }
  const range = parameterRange(sig, parameter);
  if (range) {
    const now = document.createElement("b");
    now.textContent = sig.label.slice(...range);
    line.append(sig.label.slice(0, range[0]), now, sig.label.slice(range[1]));
  } else line.append(sig.label);
  dom.append(line);
  const text = [docs(sig.parameters?.[parameter]?.documentation), docs(sig.documentation)].filter(Boolean).join("\n\n");
  if (text) {
    const more = renderMarkdown(text);
    more.classList.add("cm-signature-docs");
    dom.append(more);
  }
  return dom;
}

const shown = StateField.define<{ value: Shown; tooltip: Tooltip } | null>({
  create: () => null,
  update(now, tr) {
    for (const e of tr.effects) {
      if (!e.is(show)) continue;
      const value = e.value;
      return value && { value, tooltip: { pos: value.pos, above: true, create: (view) => ({ dom: card(view, value) }) } };
    }
    if (!now || !tr.docChanged) return now;
    const pos = tr.changes.mapPos(now.value.pos, -1);
    return { value: { ...now.value, pos }, tooltip: { ...now.tooltip, pos } };
  },
  provide: (f) => showTooltip.from(f, (s) => s?.tooltip ?? null),
});

/** How the menu's command reaches an editor's own hints. */
const asker = Facet.define<(view: EditorView) => void>();
export const showParameterHints = (view: EditorView) => view.state.facet(asker).forEach((ask) => ask(view));

const theme = EditorView.baseTheme({
  ".cm-signature": { maxWidth: "min(620px, 80vw)", padding: "6px 10px", fontSize: "12.5px" },
  ".cm-signature-label": { fontFamily: "var(--editor-font)", whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "var(--muted)" },
  ".cm-signature-label b": { color: "var(--accent)", fontWeight: "650" },
  ".cm-signature-label button": { font: "inherit", fontFamily: "var(--ui-font)", fontSize: "11.5px", marginRight: "8px", padding: "0 6px", border: "none", borderRadius: "4px", cursor: "pointer", color: "var(--text)", background: "var(--hover)" },
  ".cm-signature-docs.lsp-doc": { padding: 0 },
  ".cm-signature-docs p": { margin: "0 0 4px" },
  ".cm-signature-docs": { marginTop: "5px", maxHeight: "110px", overflow: "auto", fontFamily: "var(--ui-font)" },
});

export function signatureHelp(path: string): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      private asked = 0;
      private timer?: ReturnType<typeof setTimeout>;
      constructor(readonly view: EditorView) {}

      update(u: ViewUpdate) {
        if (u.focusChanged && !u.view.hasFocus) return this.later(() => this.hide());
        if (!u.docChanged && !u.selectionSet) return;
        const open = u.state.field(shown) !== null;
        const typed = u.docChanged && u.transactions.some((t) => t.isUserEvent("input"));
        const head = u.state.selection.main.head;
        const char = typed && u.state.selection.main.empty ? u.state.sliceDoc(Math.max(0, head - 1), head) : "";
        // Any punctuation might be a trigger; ask() checks it against the server's own list.
        if (open || /[^\w\s]/.test(char)) this.later(() => this.ask(open ? undefined : char), open ? 60 : 0);
        else this.asked++; // an answer still on its way is out of date
      }
      later(run: () => void, ms = 0) {
        clearTimeout(this.timer);
        this.timer = setTimeout(run, ms);
      }
      hide() {
        this.asked++;
        if (this.view.state.field(shown)) this.view.dispatch({ effects: show.of(null) });
      }

      /** `char`: what was typed, if that's why. Without it, asks whatever the character. */
      async ask(char?: string) {
        const id = ++this.asked;
        const { state } = this.view;
        const before = state.field(shown)?.value;
        const pos = state.selection.main.head;
        let help: SignatureHelp | null = null;
        for (const server of await lspManager.handles(path, "signatureHelpProvider").catch(() => [])) {
          const { triggerCharacters = [] } = server.capabilities.signatureHelpProvider as { triggerCharacters?: string[] };
          if (char && !triggerCharacters.includes(char)) continue;
          const context = { triggerKind: char ? 2 : before ? 3 : 1, triggerCharacter: char, isRetrigger: !!before, activeSignatureHelp: before?.help };
          help = await server.request<SignatureHelp | null>("textDocument/signatureHelp", { position: toLsp(state.doc, pos), context }, 5000).catch(() => null);
          if (help?.signatures?.length) break;
        }
        const now = this.view.state;
        if (id !== this.asked || now.doc !== state.doc || now.selection.main.head !== pos) return;
        if (!help?.signatures?.length) return this.hide();
        const same = before && before.help.signatures.length === help.signatures.length && before.help.signatures[0].label === help.signatures[0].label;
        this.view.dispatch({ effects: show.of({ help, pos: same ? before.pos : pos, chosen: same ? before.chosen : undefined }) });
      }
      destroy() {
        clearTimeout(this.timer);
        this.asked++;
      }
    },
  );
  return [
    shown,
    plugin,
    keymap.of([
      { key: "Mod-Shift-Space", run: (v) => (void v.plugin(plugin)?.ask(), true) },
      {
        key: "Escape",
        run: (v) => {
          if (!v.state.field(shown)) return false;
          v.plugin(plugin)?.hide();
          return true;
        },
      },
    ]),
    asker.of((v) => void v.plugin(plugin)?.ask()),
    theme,
  ];
}
