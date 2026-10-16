// Code actions: quick fixes for a problem ("Import 'os'", "Remove unused
// import"), refactorings, and whole-file "source" actions (Organize Imports,
// Fix All). The flow:
//
//   1. textDocument/codeAction for a range, sending that range's diagnostics
//      back to each server (they need them to offer fixes for them)
//   2. an action may come without its edit; codeAction/resolve fills it in
//   3. run it: apply its WorkspaceEdit, then run its command (if any) with
//      workspace/executeCommand on the same server; the server may answer by
//      sending us workspace/applyEdit, which we apply too
//
// Several servers can answer for one file (basedpyright and Ruff for Python):
// each action remembers which server offered it.

import type { EditorView } from "@codemirror/view";
import { lspManager, setApplyEditHandler, type ServerHandle } from "./manager";
import { toLsp, type LspPosition } from "./positions";
import { applyWorkspaceEdit } from "./apply";
import type { WorkspaceEdit } from "./edits";
import { getState, toast } from "../store";
import { pick } from "../ui/Palette";

interface LspCommand {
  title: string;
  command: string;
  arguments?: unknown[];
}

export interface CodeAction {
  title: string;
  kind?: string;
  isPreferred?: boolean;
  disabled?: { reason: string };
  edit?: WorkspaceEdit;
  command?: LspCommand;
  diagnostics?: unknown[];
  data?: unknown;
}

export interface Offered {
  action: CodeAction;
  server: ServerHandle;
}

/** Raw LSP answers are a mix of Command and CodeAction literals; normalise to CodeAction. */
export function toActions(raw: (CodeAction | LspCommand)[] | null | undefined): CodeAction[] {
  return (raw ?? []).map((x) => ("command" in x && typeof x.command === "string" ? { title: x.title, command: x as LspCommand } : (x as CodeAction)));
}

/** Preferred fixes first, then quick fixes, refactorings, source actions; disabled ones last. */
export function rankActions<T extends { action: CodeAction }>(list: T[]): T[] {
  const group = (a: CodeAction) => (a.disabled ? 9 : a.isPreferred ? 0 : (a.kind ?? "").startsWith("quickfix") ? 1 : (a.kind ?? "").startsWith("refactor") ? 2 : (a.kind ?? "").startsWith("source") ? 3 : 4);
  return [...list].sort((a, b) => group(a.action) - group(b.action) || a.action.title.localeCompare(b.action.title));
}

/** Does an action's kind fall under `only` ("source.fixAll.ruff" is under "source.fixAll")? */
export function kindMatches(kind: string | undefined, only: string[]): boolean {
  if (!only.length) return true;
  return !!kind && only.some((o) => kind === o || kind.startsWith(o + "."));
}

async function collect(view: EditorView, path: string, from: number, to: number, only: string[] = []): Promise<Offered[]> {
  const doc = view.state.doc;
  const start: LspPosition = toLsp(doc, from);
  const end: LspPosition = toLsp(doc, to);
  const servers = await lspManager.handles(path, "codeActionProvider");
  const results = await Promise.allSettled(
    servers.map(async (server) => {
      const raw = await server.request<(CodeAction | LspCommand)[] | null>("textDocument/codeAction", {
        range: { start, end },
        context: {
          diagnostics: lspManager.diagnosticsFor(path, server.name, start.line, end.line),
          only: only.length ? only : undefined,
          triggerKind: 1, // invoked
        },
      });
      return toActions(raw)
        .filter((a) => kindMatches(a.kind, only))
        .map((action) => ({ action, server }));
    }),
  );
  return rankActions(results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])));
}

/** Resolves (if needed), applies the edit, then runs the command. */
export async function runAction({ action, server }: Offered): Promise<boolean> {
  if (action.disabled) {
    toast(action.disabled.reason, "error");
    return false;
  }
  let a = action;
  const canResolve = !!(server.capabilities.codeActionProvider as { resolveProvider?: boolean } | undefined)?.resolveProvider;
  // Servers may leave the (expensive) edit out until the action is chosen.
  if (!a.edit && canResolve) a = (await server.send<CodeAction>("codeAction/resolve", a).catch(() => null)) ?? a;
  try {
    if (a.edit) {
      const applied = await applyWorkspaceEdit(a.edit);
      if (applied.error) throw new Error(applied.error);
    }
    if (a.command) await server.send("workspace/executeCommand", { command: a.command.command, arguments: a.command.arguments ?? [] });
    return true;
  } catch (e) {
    toast(`${a.title}: ${String(e).replace(/^Error: /, "")}`, "error");
    return false;
  }
}

/**
 * More entries for ⌘. when the line has a problem, from modules: "Fix with
 * Local AI", "Fix with Claude". They come after the language servers' own
 * fixes, which are exact and instant.
 */
export interface ExtraFix {
  label: string;
  detail?: string;
  run: () => void;
}
const extraFixes = new Map<string, (problems: { message: string; severity: string }[]) => ExtraFix[]>();
export function registerExtraFixes(id: string, provider: (problems: { message: string; severity: string }[]) => ExtraFix[]) {
  extraFixes.set(id, provider);
}

/** ⌘.: the fixes and refactorings for the cursor (or selection), in the palette. */
export async function quickFix(view: EditorView, path: string) {
  const sel = view.state.selection.main;
  // With no selection, ask about the whole line so fixes for a diagnostic
  // anywhere on it show up, like VS Code does.
  const line = view.state.doc.lineAt(sel.head);
  const [from, to] = sel.empty ? [line.from, line.to] : [sel.from, sel.to];
  const offered = (await collect(view, path, from, to)).filter((o) => !(o.action.kind ?? "").startsWith("source"));
  const fromLine = view.state.doc.lineAt(from).number;
  const toLine = view.state.doc.lineAt(to).number;
  const problems = (getState().diagnostics[path] ?? []).filter((d) => d.line >= fromLine && d.line <= toLine && (d.severity === "error" || d.severity === "warning"));
  const extra = problems.length ? [...extraFixes.values()].flatMap((p) => p(problems)) : [];
  if (!offered.length && !extra.length) return toast("No quick fixes here.");
  pick("Quick fix", [
    ...offered.map((o) => ({
      label: o.action.title,
      detail: [o.action.isPreferred ? "preferred" : "", o.server.label, o.action.disabled?.reason ?? ""].filter(Boolean).join(", "),
      run: () => void runAction(o),
    })),
    ...extra,
  ]);
}

/**
 * Runs whole-file source actions of the given kinds (organize imports, fix
 * all), one per server. Returns how many ran.
 */
export async function runSourceActions(view: EditorView, path: string, kinds: string[], quiet = false): Promise<number> {
  const offered = await collect(view, path, 0, view.state.doc.length, kinds);
  // One per server and kind: two servers offering "organize imports" would fight.
  const seen = new Set<string>();
  let ran = 0;
  for (const o of offered) {
    const key = `${o.server.name}:${kinds.find((k) => kindMatches(o.action.kind, [k]))}`;
    if (seen.has(key) || o.action.disabled) continue;
    seen.add(key);
    if (await runAction(o)) ran++;
  }
  if (!quiet && !ran) toast(`Nothing to do: no server offers ${kinds.join(" / ")} for this file.`);
  return ran;
}

/** Before-save hook: runs the kinds listed in settings.codeActionsOnSave. */
export async function codeActionsOnSave(path: string, view: EditorView) {
  const kinds = getState().settings.codeActionsOnSave ?? [];
  if (kinds.length) await runSourceActions(view, path, kinds, true);
}

// Servers that run a command (Ruff's "fix all", say) send the edit back to us.
setApplyEditHandler(async ({ edit }) => {
  try {
    const r = await applyWorkspaceEdit(edit as WorkspaceEdit);
    return r.error ? { applied: false, failureReason: r.error } : { applied: true };
  } catch (e) {
    return { applied: false, failureReason: String(e) };
  }
});
