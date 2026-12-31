// Peek: a definition or the references of a symbol, shown inside the editor
// under the line you're on, without leaving the file. VS Code's "peek view".
//
//   ┌ References to total (3) ─────────────────── Open  × ┐
//   │ (read-only editor of the target file)   │ app.py   2 │
//   │                                         │   12 total │
//   │                                         │ util.py  1 │
//   └─────────────────────────────────────────────────────┘
//
// It's a block widget (so it comes from a StateField, not a ViewPlugin) that
// holds its own small EditorView, and you can edit in it:
//
//   - the peeked file is open somewhere (the file you're in, say): your
//     typing goes into that document, so its tab shows unsaved as usual
//   - it isn't: the peek keeps your edits and ⌘S (with the peek focused)
//     saves the file; closing with unsaved edits offers to save them
//
// Esc closes it. With the frame or list focused (not the editor), Enter
// opens the location for real and ↑/↓ move through the list. Typing in the
// outer file closes it, since the line it hangs under may be gone.

import { ask } from "@tauri-apps/plugin-dialog";
import { Annotation, EditorState, Prec, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, WidgetType, type DecorationSet } from "@codemirror/view";
import * as api from "../api";
import { getState, toast } from "../store";
import { viewForPath } from "../editor/registry";
import { baseExtensions } from "../editor/setup";
import { rememberDiskText } from "../editor/diskSync";
import { registerSaveHandler, saveTab } from "../workspace";
import { languageFor } from "../editor/languages";
import { lspManager } from "./manager";
import { toLsp } from "./positions";
import { normalizeLocations, plural, type Location, type LocationLink } from "./edits";
import { openItem, symbolAt, toResults, type RefItem, type RefResults } from "./locations";
import { keyText } from "../commands";

interface Peek {
  id: number;
  /** Where the widget hangs: the end of the line it was opened on. */
  pos: number;
  results: RefResults;
  /** The file and line it was opened from: that result is selected first. */
  from: { path: string; line: number };
  /** Set once the widget has taken focus (it may be redrawn later). */
  focused?: boolean;
}

const openPeek = StateEffect.define<Peek>();
/** Marks a change typed in a peek and passed on to the real document. */
const fromPeek = Annotation.define<boolean>();
const closePeek = StateEffect.define<null>();
const HEIGHT = 280;
let nextId = 1;

const peekField = StateField.define<Peek | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) {
      if (e.is(openPeek)) return e.value;
      if (e.is(closePeek)) return null;
    }
    if (!tr.docChanged || !v) return v;
    // Your own typing in the peek, landing in this file: keep the peek open.
    return tr.annotation(fromPeek) ? { ...v, pos: tr.changes.mapPos(v.pos, 1) } : null;
  },
  provide: (f) =>
    EditorView.decorations.from(f, (v): DecorationSet =>
      v ? Decoration.set([Decoration.widget({ widget: new PeekWidget(v), block: true, side: 1 }).range(v.pos)]) : Decoration.none,
    ),
});

/** Added to every file editor (via lspExtension). */
export function peekExtension(): Extension {
  return [
    peekField,
    Prec.highest(keymap.of([{ key: "Escape", run: (v) => (v.state.field(peekField, false) ? (close(v), true) : false) }])),
  ];
}

function close(host: EditorView) {
  host.dispatch({ effects: closePeek.of(null) });
  host.focus();
}

function show(host: EditorView, path: string, results: RefResults) {
  const line = host.state.doc.lineAt(host.state.selection.main.head);
  const from = { path, line: line.number };
  host.dispatch({ effects: [openPeek.of({ id: nextId++, pos: line.to, results, from }), EditorView.scrollIntoView(line.to, { y: "nearest", yMargin: HEIGHT + 40 })] });
}

// ---------------- the widget ----------------

const setMark = StateEffect.define<{ line: number; from: number; to: number } | null>();
const markField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    for (const e of tr.effects) {
      if (!e.is(setMark)) continue;
      if (!e.value) return Decoration.none;
      const l = tr.state.doc.line(Math.min(e.value.line, tr.state.doc.lines));
      const marks = [Decoration.line({ class: "cm-peek-line" }).range(l.from)];
      const from = Math.min(l.from + e.value.from, l.to);
      const to = Math.min(l.from + e.value.to, l.to);
      if (to > from) marks.push(Decoration.mark({ class: "cm-peek-match" }).range(from, to));
      return Decoration.set(marks);
    }
    return set.map(tr.changes); // follows your edits in the peek
  },
  provide: (f) => EditorView.decorations.from(f),
});

class PeekWidget extends WidgetType {
  constructor(readonly peek: Peek) {
    super();
  }
  eq(o: PeekWidget) {
    return o.peek.id === this.peek.id;
  }
  get estimatedHeight() {
    return HEIGHT;
  }
  toDOM(host: EditorView) {
    const dom = build(host, this.peek.results, this.peek.from);
    if (!this.peek.focused) {
      this.peek.focused = true;
      // Focus the peek so its keys (Esc, Enter, ↑/↓) work straight away.
      requestAnimationFrame(() => dom.focus({ preventScroll: true }));
    }
    return dom;
  }
  destroy(dom: HTMLElement) {
    const d = dom as HTMLElement & { peekView?: EditorView; peekCleanup?: () => void };
    d.peekCleanup?.();
    d.peekView?.destroy();
  }
  ignoreEvent() {
    return true;
  }
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) => {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};

function build(host: EditorView, results: RefResults, origin: Peek["from"]): HTMLElement {
  const root = el("div", "cm-peek") as HTMLElement & { peekView?: EditorView; peekCleanup?: () => void };
  root.style.height = `${HEIGHT}px`;
  root.tabIndex = -1;

  const head = el("div", "cm-peek-head");
  const title = el("span", "cm-peek-title", results.title);
  const where = el("span", "cm-peek-where");
  const openBtn = el("button", "cm-peek-btn", "Open");
  openBtn.title = "Open this location (Enter)";
  const closeBtn = el("button", "cm-peek-btn", "×");
  closeBtn.title = "Close (Esc)";
  head.append(title, where, openBtn, closeBtn);

  const body = el("div", "cm-peek-body");
  const editorHost = el("div", "cm-peek-editor");
  body.append(editorHost);

  // Flatten the results so ↑/↓ can walk them.
  const flat: { path: string; item: RefItem }[] = results.files.flatMap((f) => f.items.map((item) => ({ path: f.path, item })));
  const rows: HTMLElement[] = [];
  if (flat.length > 1) {
    const list = el("div", "cm-peek-list");
    for (const f of results.files) {
      const fh = el("div", "cm-peek-file");
      fh.append(el("span", "", api.basename(f.path)), el("span", "cm-peek-count", String(f.items.length)));
      fh.title = f.path;
      list.append(fh);
      for (const item of f.items) {
        const i = flat.findIndex((x) => x.item === item);
        const row = el("div", "cm-peek-item");
        const text = item.text.trim() || "(blank line)";
        row.append(el("span", "cm-peek-ln", String(item.line)), el("span", "cm-peek-text", text));
        row.onclick = () => select(i);
        row.ondblclick = () => openAt(i);
        rows[i] = row;
        list.append(row);
      }
    }
    body.append(list);
  }
  root.append(head, body);

  const view = new EditorView({ parent: editorHost, state: EditorState.create({ doc: "" }) });
  root.peekView = view;
  let at = 0;
  let shownPath: string | null = null;
  /** Edits to files that aren't open anywhere, until saved: path → text. */
  const unsaved = new Map<string, string>();
  /** What each closed file said when the peek read it. */
  const read = new Map<string, string>();

  const showWhere = () => {
    if (!shownPath) return;
    const item = flat[at].item;
    where.textContent = `${api.basename(shownPath)}:${item.line}${unsaved.has(shownPath) ? "  ●  unsaved, " + keyText("file.save") + " saves" : ""}`;
    where.title = shownPath;
  };

  // Typing in the peek: into the open document if there is one, else kept here.
  const forward = EditorView.updateListener.of((u) => {
    if (!u.docChanged || !shownPath || u.transactions.some((t) => t.annotation(fromPeek))) return;
    const live = viewForPath(shownPath);
    if (live && live.state.doc.eq(u.startState.doc)) {
      live.dispatch({ changes: u.changes, userEvent: "input.peek", annotations: fromPeek.of(true), scrollIntoView: false });
    } else if (live) {
      // The open copy changed elsewhere since the peek read it: never save
      // over that. Show the open copy instead (this keystroke is dropped).
      const doc = live.state.doc.toString();
      queueMicrotask(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, annotations: fromPeek.of(true) }));
      toast(`${api.basename(shownPath)} changed in its tab, so the peek now shows that version.`);
    } else {
      unsaved.set(shownPath, u.state.doc.toString());
      showWhere();
    }
  });

  async function save(path: string): Promise<boolean> {
    const live = viewForPath(path);
    const tab = getState().tabs.find((t) => t.kind === "file" && t.path === path);
    if (live && tab && !unsaved.has(path)) {
      await saveTab(tab.id);
      return true;
    }
    const text = unsaved.get(path);
    if (text === undefined) return false;
    try {
      const now = await api.readFile(path).then((f) => f.text, () => null);
      if (read.has(path) && now !== read.get(path)) {
        read.delete(path); // asked once: saving again is your answer
        toast(`${api.basename(path)} changed on disk since the peek opened. Save again to replace it with yours.`, "error");
        return true;
      }
      await api.writeFile(path, text);
      rememberDiskText(path, text);
      read.set(path, text);
      unsaved.delete(path);
      showWhere();
      toast(`Saved ${api.basename(path)}`);
    } catch (e) {
      toast(`Couldn't save ${api.basename(path)}: ${e}`, "error");
    }
    return true;
  }

  // ⌘S while the peek has focus saves the peeked file, not the outer tab.
  const unregister = registerSaveHandler(async () => (root.contains(document.activeElement) && shownPath ? save(shownPath) : false));
  root.peekCleanup = () => {
    unregister();
    if (!unsaved.size) return;
    const pending = new Map(unsaved);
    const names = [...pending.keys()].map((p) => api.basename(p)).join(", ");
    toast(`The peek closed with unsaved changes to ${names}.`, "info", {
      label: "Save",
      run: async () => {
        for (const [p, text] of pending) {
          const now = await api.readFile(p).then((f) => f.text, () => null);
          const newer = read.has(p) && now !== read.get(p);
          if (newer && !(await ask(`${api.basename(p)} changed on disk since the peek opened. Replace it with your version?`, { title: "Save", kind: "warning", okLabel: "Replace" }))) continue;
          await api.writeFile(p, text).catch((e) => toast(`Couldn't save ${api.basename(p)}: ${e}`, "error"));
          rememberDiskText(p, text);
        }
        toast(`Saved ${names}`);
      },
    });
  };

  async function select(i: number) {
    at = Math.max(0, Math.min(i, flat.length - 1));
    const { path, item } = flat[at];
    rows.forEach((r, j) => r?.classList.toggle("on", j === at));
    rows[at]?.scrollIntoView({ block: "nearest" });
    if (shownPath !== path) {
      const text =
        unsaved.get(path) ??
        viewForPath(path)?.state.doc.toString() ??
        (await api.readFile(path).then((f) => (read.set(path, f.text), f.text)).catch((e) => `Couldn't read ${path}: ${e}`));
      if (flat[at].path !== path) return; // another pick came in meanwhile
      shownPath = path;
      view.setState(
        EditorState.create({
          doc: text,
          extensions: [baseExtensions(getState().settings, false), languageFor(path).support(), markField, forward],
        }),
      );
    }
    showWhere();
    const line = view.state.doc.line(Math.min(item.line, view.state.doc.lines));
    const from = Math.min(line.from + item.from, line.to);
    view.dispatch({
      selection: { anchor: from },
      effects: [setMark.of({ line: item.line, from: item.from, to: item.to }), EditorView.scrollIntoView(line.from, { y: "center" })],
    });
  }

  function openAt(i: number) {
    const { path, item } = flat[i];
    close(host);
    openItem(path, item);
  }

  openBtn.onclick = () => openAt(at);
  closeBtn.onclick = () => close(host);
  root.addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return; // the editor used it (closing completion, say)
    // In the editor, Enter and the arrows are for typing.
    const inEditor = view.dom.contains(e.target as Node);
    if (e.key === "Escape") close(host);
    else if (inEditor) return;
    else if (e.key === "Enter") openAt(at);
    else if (e.key === "ArrowDown" && flat.length > 1) select(at + 1);
    else if (e.key === "ArrowUp" && flat.length > 1) select(at - 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  });

  select(Math.max(0, flat.findIndex((x) => x.path === origin.path && x.item.line === origin.line)));
  return root;
}

// ---------------- commands ----------------

const KINDS = {
  definition: { method: "textDocument/definition", capability: "definitionProvider" },
  implementation: { method: "textDocument/implementation", capability: "implementationProvider" },
} as const;

/** Peek Definition (⌥F12) and Peek Implementation (⇧⌘F12). */
export async function peekLocations(view: EditorView, path: string, kind: keyof typeof KINDS, pos = view.state.selection.main.head) {
  const { method, capability } = KINDS[kind];
  const name = symbolAt(view, pos);
  if (!(await lspManager.handles(path, capability)).length) return toast(`No language server for this file supports Peek ${kind === "definition" ? "Definition" : "Implementation"}.`);
  let res: Location | Location[] | LocationLink[] | null;
  try {
    res = await lspManager.requestFirst(path, method, capability, { position: toLsp(view.state.doc, pos) });
  } catch (e) {
    return toast(String(e), "error");
  }
  const locs = normalizeLocations(res);
  if (!locs.length) return toast(`No ${kind} found for ${name}`);
  show(view, path, await toResults(locs.length === 1 ? `${kind === "definition" ? "Definition" : "Implementation"} of ${name}` : `${plural(locs.length, kind)} of ${name}`, locs));
}

/** Peek References (⇧⌥F12). */
export async function peekReferences(view: EditorView, path: string, pos = view.state.selection.main.head) {
  const name = symbolAt(view, pos);
  let answers: Location[][];
  try {
    await lspManager.flushAll();
    answers = await lspManager.requestAll<Location[]>(path, "textDocument/references", "referencesProvider", {
      position: toLsp(view.state.doc, pos),
      context: { includeDeclaration: true },
    });
  } catch (e) {
    return toast(String(e), "error");
  }
  const locs = answers.flat();
  if (!locs.length) return toast(`No references to ${name} found`);
  show(view, path, await toResults(`${plural(locs.length, "reference")} to ${name}`, locs));
}
