// The editor's right-click menu. Modules add items with
// registerEditorMenuItems(); the menu itself installs on first use, and
// until something registers, the editor keeps the browser's own menu.
//
//   registerEditorMenuItems("claude", 10, (view) => [
//     { label: "Explain this", command: "claude.explain" },
//   ]);
//
// Items are grouped by provider (separated by a line) and ordered by `order`.
// Cut / Copy / Paste always come last.

import type { EditorView } from "@codemirror/view";
import { EditorView as View } from "@codemirror/view";
import { keyFor, registerCommand, runCommand } from "../commands";
import { displayBinding } from "../keys";
import { toast } from "../store";
import { activeEditorReady } from "./registry";

export interface EditorMenuItem {
  label: string;
  /** Run this command (its key is shown next to the label)… */
  command?: string;
  /** …or this function. */
  run?: () => void;
  disabled?: boolean;
}

type Provider = { id: string; order: number; items: (view: EditorView) => EditorMenuItem[] };
const providers: Provider[] = [];

export function registerEditorMenuItems(id: string, order: number, items: Provider["items"]) {
  const i = providers.findIndex((p) => p.id === id);
  if (i >= 0) providers.splice(i, 1);
  providers.push({ id, order, items });
  providers.sort((a, b) => a.order - b.order);
  install();
}

const clipboardItems = (view: EditorView): EditorMenuItem[] => {
  const sel = view.state.selection.main;
  const text = view.state.sliceDoc(sel.from, sel.to);
  const readOnly = view.state.readOnly;
  return [
    {
      label: "Cut",
      disabled: sel.empty || readOnly,
      run: () => navigator.clipboard.writeText(text).then(() => view.dispatch(view.state.replaceSelection(""))),
    },
    { label: "Copy", disabled: sel.empty, run: () => void navigator.clipboard.writeText(text) },
    {
      label: "Paste",
      disabled: readOnly,
      run: () =>
        navigator.clipboard
          .readText()
          .then((t) => view.dispatch(view.state.replaceSelection(t)))
          .catch(() => toast(`Use ${displayBinding("Mod-v")} to paste here.`)),
    },
  ];
};

let menu: HTMLElement | null = null;

function close() {
  menu?.remove();
  menu = null;
}

function show(view: EditorView, x: number, y: number) {
  close();
  const groups = [...providers.map((p) => p.items(view)), clipboardItems(view)].filter((g) => g.length);
  const el = document.createElement("div");
  el.className = "context-menu editor-menu";
  el.setAttribute("role", "menu");
  groups.forEach((items, gi) => {
    if (gi > 0) el.appendChild(Object.assign(document.createElement("div"), { className: "menu-sep" }));
    for (const item of items) {
      const b = document.createElement("button");
      b.setAttribute("role", "menuitem");
      b.disabled = !!item.disabled;
      const label = document.createElement("span");
      label.textContent = item.label;
      b.appendChild(label);
      const key = item.command ? keyFor(item.command) : "";
      if (key) {
        const k = document.createElement("kbd");
        k.textContent = displayBinding(key);
        b.appendChild(k);
      }
      b.addEventListener("click", () => {
        close();
        view.focus();
        if (item.command) runCommand(item.command).catch((e) => toast(String(e), "error"));
        else item.run?.();
      });
      el.appendChild(b);
    }
  });
  document.body.appendChild(el);
  // Keep it on screen.
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  menu = el;
}

let installed = false;
function install() {
  if (installed) return;
  installed = true;
  // The keyboard way in: the menu at the cursor.
  registerCommand({
    id: "editor.contextMenu",
    category: "Editor",
    title: "Show Editor Context Menu",
    key: "Shift-F10",
    run: () =>
      void activeEditorReady().then((view) => {
        const at = view?.coordsAtPos(view.state.selection.main.head);
        if (view && at) show(view, at.left, at.bottom + 4);
      }),
  });
  document.addEventListener("contextmenu", (e) => {
    const target = e.target as HTMLElement | null;
    const dom = target?.closest?.(".file-editor .cm-editor") as HTMLElement | null;
    const view = dom && View.findFromDOM(dom);
    if (!view) return;
    e.preventDefault();
    // Right-clicking outside the selection moves the cursor there first, so
    // "Explain this" means the line you clicked.
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    const sel = view.state.selection.main;
    if (pos !== null && (pos < sel.from || pos > sel.to)) view.dispatch({ selection: { anchor: pos } });
    show(view, e.clientX, e.clientY);
  });
  document.addEventListener("mousedown", (e) => {
    if (menu && !menu.contains(e.target as Node)) close();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (menu && e.key === "Escape") close();
  }, true);
  window.addEventListener("blur", close);
  window.addEventListener("resize", close);
  document.addEventListener("scroll", close, true);
}
