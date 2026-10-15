// Rename symbol (F2).
//
//   1. textDocument/prepareRename (if the server offers it): "can this be
//      renamed, and which range is the name?" It may also suggest the text.
//   2. A small input box over the name, prefilled and selected.
//   3. textDocument/rename with the new name → a WorkspaceEdit touching every
//      file that uses it, applied by apply.ts.
//   4. A toast says how much changed and offers Undo for all of it.
//
// Prepare and rename go to the same server: a Python file is open in both
// basedpyright and Ruff, and only one of them knows how to rename.

import { StateEffect, StateField } from "@codemirror/state";
import { EditorView, showTooltip, type Tooltip } from "@codemirror/view";
import { toast } from "../store";
import { lspManager, type ServerHandle } from "./manager";
import { fromLsp, toLsp } from "./positions";
import { applyWorkspaceEdit } from "./apply";
import { plural, type LspRange, type WorkspaceEdit } from "./edits";

type PrepareResult = LspRange | { range: LspRange; placeholder: string } | { defaultBehavior: boolean } | null;

interface Box {
  from: number;
  to: number;
  text: string;
  submit: (name: string) => void;
}

const setBox = StateEffect.define<Box | null>();

const boxField = StateField.define<Tooltip | null>({
  create: () => null,
  update(tip, tr) {
    for (const e of tr.effects) if (e.is(setBox)) return e.value ? boxTooltip(e.value) : null;
    // The text moved under the box (another view, a server edit): drop it.
    return tip && tr.docChanged ? null : tip;
  },
  provide: (f) => showTooltip.from(f),
});

const boxTheme = EditorView.theme({
  ".cm-tooltip.cm-rename-box": {
    padding: "4px",
    border: "1px solid var(--accent)",
    borderRadius: "6px",
    background: "var(--panel)",
    boxShadow: "0 6px 18px rgba(0, 0, 0, 0.25)",
  },
  ".cm-rename-box input": {
    font: "inherit",
    fontFamily: "var(--editor-font)",
    fontSize: "var(--editor-size)",
    minWidth: "16ch",
    padding: "2px 6px",
    color: "var(--text)",
    background: "var(--bg)",
    border: "1px solid var(--border)",
    borderRadius: "4px",
    outline: "none",
  },
  ".cm-rename-box .cm-rename-hint": { display: "block", padding: "3px 2px 0", fontSize: "11px", color: "var(--muted)" },
});

function closeBox(view: EditorView) {
  if (view.state.field(boxField, false)) view.dispatch({ effects: setBox.of(null) });
}

function boxTooltip(box: Box): Tooltip {
  return {
    pos: box.from,
    above: false,
    create(view) {
      const dom = document.createElement("div");
      dom.className = "cm-rename-box";
      const input = document.createElement("input");
      input.value = box.text;
      input.spellcheck = false;
      input.setAttribute("aria-label", "New name");
      input.style.width = `${Math.max(16, box.text.length + 4)}ch`;
      const hint = document.createElement("span");
      hint.className = "cm-rename-hint";
      hint.textContent = "Enter to rename, Esc to cancel";
      dom.append(input, hint);
      let done = false;
      const finish = (name: string | null) => {
        if (done) return;
        done = true;
        closeBox(view);
        view.focus();
        if (name !== null) box.submit(name);
      };
      input.addEventListener("keydown", (e) => {
        e.stopPropagation(); // keep Enter/Esc away from the editor's keymap
        if (e.key === "Enter") {
          e.preventDefault();
          finish(input.value.trim());
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      });
      input.addEventListener("blur", () => finish(null));
      input.addEventListener("input", () => (input.style.width = `${Math.max(16, input.value.length + 4)}ch`));
      return {
        dom,
        mount() {
          input.focus();
          input.select();
        },
      };
    },
  };
}

/** The range and current name to rename at `pos`, or a reason it can't be renamed. */
async function prepare(view: EditorView, server: ServerHandle, pos: number): Promise<{ from: number; to: number; text: string } | string> {
  const doc = view.state.doc;
  const wordAt = () => {
    const w = view.state.wordAt(pos);
    return w ? { from: w.from, to: w.to, text: doc.sliceString(w.from, w.to) } : "No symbol at the cursor.";
  };
  const provider = server.capabilities.renameProvider;
  if (!(typeof provider === "object" && provider && (provider as { prepareProvider?: boolean }).prepareProvider)) return wordAt();
  let res: PrepareResult;
  try {
    res = await server.request<PrepareResult>("textDocument/prepareRename", { position: toLsp(doc, pos) });
  } catch (e) {
    return e instanceof Error ? e.message : String(e); // servers explain why, e.g. "can't rename a built-in"
  }
  if (!res) return "This symbol can't be renamed.";
  if ("defaultBehavior" in res) return wordAt();
  const range = "range" in res ? res.range : res;
  const from = fromLsp(doc, range.start);
  const to = fromLsp(doc, range.end);
  return { from, to, text: "placeholder" in res ? res.placeholder : doc.sliceString(from, to) };
}

export async function renameSymbol(view: EditorView, path: string) {
  const pos = view.state.selection.main.head;
  await lspManager.flushAll(); // the server must see every open file as it is now
  const [server] = await lspManager.handles(path, "renameProvider");
  if (!server) return toast("No language server for this file can rename symbols.");
  const target = await prepare(view, server, pos);
  if (typeof target === "string") return toast(target);
  if (view.state.selection.main.head !== pos) return; // the cursor moved while we waited
  const submit = (newName: string) => void doRename(view, server, pos, target.text, newName);
  if (!view.state.field(boxField, false)) view.dispatch({ effects: StateEffect.appendConfig.of([boxField, boxTheme]) });
  view.dispatch({ effects: setBox.of({ ...target, submit }) });
}

async function doRename(view: EditorView, server: ServerHandle, pos: number, oldName: string, newName: string) {
  if (!newName || newName === oldName) return;
  let edit: WorkspaceEdit | null;
  try {
    await lspManager.flushAll();
    edit = await server.request<WorkspaceEdit | null>("textDocument/rename", { position: toLsp(view.state.doc, pos), newName }, 60_000);
  } catch (e) {
    return toast(`Rename failed: ${e instanceof Error ? e.message : e}`, "error");
  }
  if (!edit) return toast(`${server.label} found nothing to rename.`);
  let applied;
  try {
    applied = await applyWorkspaceEdit(edit);
  } catch (e) {
    return toast(e instanceof Error ? e.message : String(e), "error");
  }
  const undo = {
    label: "Undo",
    run: async () => {
      const problems = await applied.undo();
      toast(problems.length ? `Undone, except: ${problems.join("; ")}` : `Renamed back to ${oldName}`, problems.length ? "error" : "info");
    },
  };
  if (applied.error) return toast(`Rename stopped partway: ${applied.error}`, "error", undo);
  toast(`Renamed in ${plural(applied.edits, "place")} across ${plural(applied.files, "file")}`, "info", undo);
}
