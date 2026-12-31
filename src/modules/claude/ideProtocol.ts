// Perihelion as Claude Code's IDE, the protocol part (pure; claude.test.ts): MCP
// over the WebSocket that src-tauri/src/claude_ide.rs serves. Claude Code is
// the client: it initializes, lists the tools, and calls them. The tools and
// their answers match what Claude Code expects from its VS Code and JetBrains
// extensions:
//
//   openDiff        show a proposed edit; answer FILE_SAVED + the final text
//                   (accepted, maybe edited), DIFF_REJECTED, or TAB_CLOSED
//   close_tab       Claude is done with a diff (answered in its terminal)
//   closeAllDiffTabs, getDiagnostics, openFile, getCurrentSelection,
//   getLatestSelection, getOpenEditors, getWorkspaceFolders,
//   checkDocumentDirty, saveDocument
//
// and Perihelion sends selection_changed as you move around, so Claude always knows
// what you're looking at. ide.ts connects this to the real editor.

export interface Range {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

export interface Selection {
  /** Absolute path. */
  filePath: string;
  text: string;
  /** 0-based, like LSP. */
  selection: Range & { isEmpty: boolean };
}

export interface EditorDiagnostic {
  /** Absolute path. */
  path: string;
  /** 1-based (Perihelion's store). */
  line: number;
  col: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  source?: string;
}

/** What the tools need from the editor (the real one in ide.ts, a fake in tests). */
export interface IdeEditor {
  root(): string | null;
  selection(): Selection | null;
  openEditors(): { path: string; active: boolean; dirty: boolean; language: string }[];
  /** Waits for language servers that were snoozing. */
  diagnostics(): EditorDiagnostic[] | Promise<EditorDiagnostic[]>;
  openFile(path: string, startText?: string, endText?: string): Promise<void>;
  save(path: string): Promise<boolean>;
  /** Shows a proposed edit; resolves with the text to keep, or null if rejected. "closed": closed by Claude. */
  showDiff(tabName: string, path: string, newText: string): Promise<string | null | "closed">;
  closeDiff(tabName: string): boolean;
  closeAllDiffs(): number;
}

type Json = Record<string, unknown>;
const text = (t: string) => ({ content: [{ type: "text", text: t }] });
const json = (v: unknown) => text(JSON.stringify(v));

export const fileUri = (path: string) => {
  const abs = path.startsWith("/") ? path : `/${path}`; // C:/… → /C:/…
  return `file://${abs.split("/").map(encodeURIComponent).join("/").replace(/^\/([A-Za-z])%3A/, "/$1:")}`;
};
export const uriPath = (uri: string) => {
  const p = decodeURIComponent(uri.replace(/^file:\/\//, ""));
  return /^\/[A-Za-z]:/.test(p) ? p.slice(1) : p;
};

const SEVERITY = { error: "Error", warning: "Warning", info: "Info", hint: "Hint" } as const;

/** Perihelion's problems in the shape Claude reads (one entry per file, 0-based ranges). */
export function toClaudeDiagnostics(list: EditorDiagnostic[], onlyPath?: string) {
  const byFile = new Map<string, EditorDiagnostic[]>();
  for (const d of list) {
    if (onlyPath && d.path !== onlyPath) continue;
    byFile.set(d.path, [...(byFile.get(d.path) ?? []), d]);
  }
  if (onlyPath && !byFile.size) byFile.set(onlyPath, []);
  return [...byFile].map(([path, ds]) => ({
    uri: fileUri(path),
    diagnostics: ds.map((d) => ({
      message: d.message,
      severity: SEVERITY[d.severity],
      ...(d.source ? { source: d.source } : {}),
      range: { start: { line: d.line - 1, character: d.col - 1 }, end: { line: d.line - 1, character: d.col - 1 } },
    })),
  }));
}

const str = { type: "string" };
export const TOOLS = [
  { name: "openDiff", description: "Show a proposed change to a file as a diff the user can accept or reject.", inputSchema: { type: "object", properties: { old_file_path: str, new_file_path: str, new_file_contents: str, tab_name: str }, required: ["old_file_path", "new_file_path", "new_file_contents", "tab_name"] } },
  { name: "close_tab", description: "Close a diff tab.", inputSchema: { type: "object", properties: { tab_name: str }, required: ["tab_name"] } },
  { name: "closeAllDiffTabs", description: "Close every diff tab.", inputSchema: { type: "object", properties: {} } },
  { name: "getDiagnostics", description: "Problems (errors, warnings) the editor shows, for one file (uri) or all open files.", inputSchema: { type: "object", properties: { uri: str } } },
  { name: "openFile", description: "Open a file in the editor, optionally selecting from startText to endText.", inputSchema: { type: "object", properties: { filePath: str, preview: { type: "boolean" }, startText: str, endText: str, selectToEndOfLine: { type: "boolean" }, makeFrontmost: { type: "boolean" } }, required: ["filePath"] } },
  { name: "getCurrentSelection", description: "The selected text in the active editor.", inputSchema: { type: "object", properties: {} } },
  { name: "getLatestSelection", description: "The most recent selection in any editor.", inputSchema: { type: "object", properties: {} } },
  { name: "getOpenEditors", description: "The files open in the editor.", inputSchema: { type: "object", properties: {} } },
  { name: "getWorkspaceFolders", description: "The folder open in the editor.", inputSchema: { type: "object", properties: {} } },
  { name: "checkDocumentDirty", description: "Whether a file has unsaved changes.", inputSchema: { type: "object", properties: { filePath: str }, required: ["filePath"] } },
  { name: "saveDocument", description: "Save a file's unsaved changes.", inputSchema: { type: "object", properties: { filePath: str }, required: ["filePath"] } },
];

/** One tool call. Resolves with an MCP tool result. */
export async function callTool(editor: IdeEditor, name: string, args: Json, latest: Selection | null): Promise<unknown> {
  const s = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : "");
  switch (name) {
    case "openDiff": {
      const out = await editor.showDiff(s("tab_name"), s("new_file_path") || s("old_file_path"), s("new_file_contents"));
      if (out === "closed") return text("TAB_CLOSED");
      if (out === null) return text("DIFF_REJECTED");
      return { content: [{ type: "text", text: "FILE_SAVED" }, { type: "text", text: out }] };
    }
    case "close_tab":
      editor.closeDiff(s("tab_name"));
      return text("TAB_CLOSED");
    case "closeAllDiffTabs":
      return text(`CLOSED_${editor.closeAllDiffs()}_DIFF_TABS`);
    case "getDiagnostics":
      return json(toClaudeDiagnostics(await editor.diagnostics(), s("uri") ? uriPath(s("uri")) : undefined));
    case "openFile":
      await editor.openFile(s("filePath"), s("startText") || undefined, s("endText") || undefined);
      return text(`Opened file: ${s("filePath")}`);
    case "getCurrentSelection":
    case "getLatestSelection": {
      const sel = name === "getCurrentSelection" ? editor.selection() : (editor.selection() ?? latest);
      return json(sel ? { success: true, ...sel, fileUrl: fileUri(sel.filePath) } : { success: false, message: "No active editor found" });
    }
    case "getOpenEditors":
      return json({
        tabs: editor.openEditors().map((t) => ({ uri: fileUri(t.path), isActive: t.active, label: t.path.split("/").pop(), languageId: t.language, isDirty: t.dirty })),
      });
    case "getWorkspaceFolders": {
      const root = editor.root();
      return json({ success: true, folders: root ? [{ name: root.split("/").pop(), uri: fileUri(root), path: root }] : [], rootPath: root });
    }
    case "checkDocumentDirty": {
      const t = editor.openEditors().find((e) => e.path === s("filePath"));
      return json(t ? { success: true, filePath: t.path, isDirty: t.dirty, isUntitled: false } : { success: false, message: `Document not open: ${s("filePath")}` });
    }
    case "saveDocument": {
      const ok = await editor.save(s("filePath"));
      return json(ok ? { success: true, filePath: s("filePath"), saved: true } : { success: false, message: `Document not open: ${s("filePath")}` });
    }
  }
  throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32601 });
}

/** One JSON-RPC message from Claude: the reply to send, or null for a notification. */
export async function handleMessage(
  editor: IdeEditor,
  msg: { id?: string | number; method?: string; params?: Json },
  latest: Selection | null,
  onConnected: () => void,
): Promise<Json | null> {
  const { id, method, params = {} } = msg;
  if (id === undefined || id === null) {
    if (method === "ide_connected" || method === "notifications/initialized") onConnected();
    return null;
  }
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  try {
    switch (method) {
      case "initialize":
        return ok({
          protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-03-26",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "perihelion", version: "1.0.0" },
        });
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: TOOLS });
      case "tools/call":
        return ok(await callTool(editor, String(params.name ?? ""), (params.arguments as Json) ?? {}, latest));
      case "prompts/list":
        return ok({ prompts: [] });
      case "resources/list":
        return ok({ resources: [] });
      default:
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
    }
  } catch (e) {
    const err = e as { code?: number; message?: string };
    return { jsonrpc: "2.0", id, error: { code: err.code ?? -32603, message: err.message ?? String(e) } };
  }
}

/** The notification Perihelion sends as the selection moves. */
export const selectionChanged = (s: Selection) => ({
  jsonrpc: "2.0",
  method: "selection_changed",
  params: { text: s.text, filePath: s.filePath, fileUrl: fileUri(s.filePath), selection: s.selection },
});

/** "Add Selection to Claude": Claude puts @file#lines into its prompt itself (0-based lines). */
export const atMentioned = (filePath: string, lineStart?: number, lineEnd?: number) => ({
  jsonrpc: "2.0",
  method: "at_mentioned",
  params: { filePath, ...(lineStart !== undefined ? { lineStart } : {}), ...(lineEnd !== undefined ? { lineEnd } : {}) },
});
