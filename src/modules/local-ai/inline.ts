// Inline completions: after a short pause in typing, a small local code
// model (qwen2.5-coder:1.5b by default, Settings → Local AI → Inline
// completions) suggests what comes next. It shows as faint "ghost" text at
// the cursor; Tab accepts it, Esc or carrying on typing dismisses it. Free
// and private: it's Ollama on your own machine, the same host as Local AI.
//
// Only when the cursor is at the end of a line (or before closing brackets),
// never while the autocomplete list is open, and stale answers are dropped.
// trimSuggestion and shouldSuggest are pure (local-ai.test.ts).

import { withoutSmallModels } from "../../lowMemory";
import { completionStatus } from "@codemirror/autocomplete";
import { Prec, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { getState, toast } from "../../store";
import { localAiSettings } from "./client";

export const DEFAULT_INLINE_MODEL = "qwen2.5-coder:1.5b";
const PAUSE_MS = 350;
const PREFIX_CHARS = 3000;
const SUFFIX_CHARS = 1500;
const MAX_LINES = 8;

/** The model to use, or null when inline completions are off. */
export function inlineModel(): string | null {
  if (withoutSmallModels(getState().settings)) return null;
  const m = (getState().settings.localAi as { inlineModel?: string } | undefined)?.inlineModel;
  const model = (m === undefined ? DEFAULT_INLINE_MODEL : m).trim();
  return model && model.toLowerCase() !== "off" ? model : null;
}

/** Worth asking here? At the end of the line (or only closing brackets after the cursor), with something typed on it or above. */
export function shouldSuggest(lineBefore: string, lineAfter: string, textBefore: string): boolean {
  if (!/^[\s)\]}>"'`;,]*$/.test(lineAfter)) return false;
  if (!textBefore.trim()) return false;
  // Right after a word character or an opening/operator: mid-identifier counts too.
  return lineBefore.trim().length > 0 || /\n\s*$/.test(textBefore);
}

/** Clean up what the model wrote: no repeat of what follows the cursor, a few lines at most, nothing that's only whitespace. */
export function trimSuggestion(text: string, suffix: string): string {
  let t = text.replace(/\r\n/g, "\n");
  // The model sometimes rewrites what's already after the cursor: cut it where that starts.
  const after = suffix.replace(/^\s+/, "").split("\n")[0];
  if (after.trim().length >= 3) {
    const at = t.indexOf(after);
    if (at >= 0) t = t.slice(0, at);
  }
  const lines = t.split("\n");
  if (lines.length > MAX_LINES) t = lines.slice(0, MAX_LINES).join("\n");
  t = t.replace(/\s+$/, "");
  return t.trim() ? t : "";
}

// ---------------- the editor side ----------------

interface Ghost {
  pos: number;
  text: string;
}
const setGhost = StateEffect.define<Ghost | null>();

const ghostField = StateField.define<Ghost | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setGhost)) return e.value;
    // Anything else that changes the text or moves the cursor makes it stale.
    if (value && (tr.docChanged || tr.selection)) return null;
    return value;
  },
  provide: (f) =>
    EditorView.decorations.from(f, (g): DecorationSet => (g ? Decoration.set([Decoration.widget({ widget: new GhostText(g.text), side: 1 }).range(g.pos)]) : Decoration.none)),
});

class GhostText extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(o: GhostText) {
    return o.text === this.text;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-ghost";
    s.textContent = this.text;
    s.title = "Tab to accept · Esc to dismiss (local model)";
    return s;
  }
  ignoreEvent() {
    return true;
  }
}

function accept(view: EditorView): boolean {
  const g = view.state.field(ghostField, false);
  if (!g || completionStatus(view.state) === "active") return false;
  view.dispatch({ changes: { from: g.pos, insert: g.text }, selection: { anchor: g.pos + g.text.length }, effects: setGhost.of(null), userEvent: "input.complete" });
  return true;
}

function dismiss(view: EditorView): boolean {
  if (!view.state.field(ghostField, false)) return false;
  view.dispatch({ effects: setGhost.of(null) });
  return true;
}

let warned = false;
let pausedForSession = false;

export function inlineCompletion(): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      timer: ReturnType<typeof setTimeout> | undefined;
      seq = 0;
      constructor(readonly view: EditorView) {}
      update(u: ViewUpdate) {
        const typed = u.transactions.some((t) => t.isUserEvent("input.type") || t.isUserEvent("delete"));
        if (u.docChanged || u.selectionSet) {
          clearTimeout(this.timer);
          this.seq++;
        }
        if (typed && u.state.selection.main.empty) this.timer = setTimeout(() => void this.ask(), PAUSE_MS);
      }
      async ask() {
        const model = inlineModel();
        if (!model || pausedForSession || !this.view.hasFocus) return;
        const { state } = this.view;
        if (completionStatus(state) === "active" || !state.selection.main.empty) return;
        const pos = state.selection.main.head;
        const line = state.doc.lineAt(pos);
        const before = state.sliceDoc(Math.max(0, pos - PREFIX_CHARS), pos);
        const after = state.sliceDoc(pos, Math.min(state.doc.length, pos + SUFFIX_CHARS));
        if (!shouldSuggest(state.sliceDoc(line.from, pos), state.sliceDoc(pos, line.to), before)) return;
        const seq = ++this.seq;
        try {
          const raw = await invoke<string>("ollama_complete", { host: localAiSettings().host, model, prefix: before, suffix: after, maxTokens: 96 });
          // Typed or moved meanwhile: this answer is for a cursor that's gone.
          if (seq !== this.seq || this.view.state.selection.main.head !== pos || completionStatus(this.view.state) === "active") return;
          const text = trimSuggestion(raw, after);
          if (text) this.view.dispatch({ effects: setGhost.of({ pos, text }) });
        } catch (e) {
          const msg = String(e instanceof Error ? e.message : e);
          if (/405|method not allowed/i.test(msg)) {
            // homebase older than 2026-10-15 only passes chat through.
            pausedForSession = true;
            toast("Inline completions need a newer homebase on the PC (it has to pass /api/generate through). Update it, then restart Perihelion.");
          } else if (/not found|no such model|pull/i.test(msg)) {
            pausedForSession = true;
            toast(`Inline completions need the ${model} model in Ollama (ollama pull ${model}), or turn them off in Settings → Local AI.`);
          } else if (!warned) {
            warned = true;
            console.warn(`Inline completion failed: ${msg}`);
          }
        }
      }
      destroy() {
        clearTimeout(this.timer);
      }
    },
  );
  return [
    ghostField,
    plugin,
    Prec.highest(
      keymap.of([
        { key: "Tab", run: accept },
        { key: "Escape", run: dismiss },
      ]),
    ),
  ];
}

/** ⌘⇧P → "Local AI: Pause Inline Completions" (until Perihelion restarts, or Resume). */
export function toggleInlinePause(): boolean {
  pausedForSession = !pausedForSession;
  return pausedForSession;
}
