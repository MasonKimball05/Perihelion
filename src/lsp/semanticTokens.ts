// Richer colors: the language server says what each name is, so a type, a
// parameter and a constant look different even where the syntax alone can't
// tell. Asked for once typing pauses; until then colors move with the text.
// The reading is in tokenColors.ts.

import { RangeSetBuilder, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { getState } from "../store";
import { afterTyping } from "./afterTyping";
import { lspManager } from "./manager";
import { decodeTokens, type TokenLegend } from "./tokenColors";

/** Bigger files keep the syntax's colors: the whole answer comes again after each change. */
const MOST = 400_000;

const setColors = StateEffect.define<DecorationSet>();
const colors = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setColors)) return e.value;
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const marks = new Map<string, Decoration>();
function mark(color: string): Decoration {
  let m = marks.get(color);
  if (!m) marks.set(color, (m = Decoration.mark({ class: color.split(" ").map((c) => `sem-${c}`).join(" ") })));
  return m;
}

interface Provider {
  legend: TokenLegend;
  full?: boolean | object;
}

export function semanticTokens(path: string): Extension {
  const load = async (view: EditorView, wanted: () => boolean) => {
    const { doc } = view.state;
    const clear = () => void (wanted() && view.state.field(colors).size && view.dispatch({ effects: setColors.of(Decoration.none) }));
    if (!getState().settings.semanticColors || doc.length > MOST) return clear();
    const servers = await lspManager.handles(path, "semanticTokensProvider");
    const server = servers.find((s) => (s.capabilities.semanticTokensProvider as Provider).full);
    if (!server) return clear();
    const answer = await server.request<{ data: number[] } | null>("textDocument/semanticTokens/full", {});
    if (!answer || !wanted()) return;
    const set = new RangeSetBuilder<Decoration>();
    let last = 0;
    for (const t of decodeTokens(answer.data, (server.capabilities.semanticTokensProvider as Provider).legend)) {
      if (t.line >= doc.lines) break;
      const line = doc.line(t.line + 1);
      const from = Math.max(last, line.from + t.character);
      const to = Math.min(line.from + t.character + t.length, line.to);
      if (to <= from) continue;
      set.add(from, to, mark(t.color));
      last = to;
    }
    view.dispatch({ effects: setColors.of(set.finish()) });
  };
  return [colors, afterTyping("semanticTokens", (s) => s.semanticColors, load), theme];
}

const color = (name: string) => ({ color: `var(--${name})`, fontStyle: "normal" });
const theme = EditorView.baseTheme({
  ".sem-type": color("type"),
  ".sem-fn": color("fn"),
  ".sem-prop": color("prop"),
  ".sem-variable": color("variable"),
  // Parameters: between a variable and a property, so they stand apart in every theme.
  ".sem-param": { color: "color-mix(in srgb, var(--variable) 55%, var(--prop))" },
  ".sem-constant": color("constant"),
  ".sem-comment": { color: "var(--comment)" },
  ".sem-deprecated": { textDecoration: "line-through" },
});
