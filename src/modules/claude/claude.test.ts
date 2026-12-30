// Tests for the Claude module's pure parts: prompt building and stream-json parsing.

import { atMentioned, fileUri, handleMessage, selectionChanged, uriPath, type IdeEditor, type Selection } from "./ideProtocol";
import { describe, expect, it } from "vitest";
import {
  bracketedPaste,
  buildPrompt,
  displayPath,
  fence,
  fileRef,
  launchCommand,
  quickExplainPrompt,
  rangeRef,
  sanitizeForPty,
  type CodeContext,
} from "./prompts";
import { describeTool, explainFailure, StreamParser } from "./stream";
import { parseInline, parseMarkdown } from "./markdown";
// A real `claude -p` run (Claude Code 2.1.181, Haiku), trimmed of signatures and ids.
import fixtureText from "./fixtures/explain.stream.jsonl?raw";

const ctx = (over: Partial<CodeContext> = {}): CodeContext => ({
  root: "/work/app",
  path: "/work/app/src/util.ts",
  fromLine: 3,
  toLine: 7,
  text: "const double = (x: number) => x * 2;",
  language: "typescript",
  ...over,
});

describe("claude prompts: paths and references", () => {
  it("writes paths relative to the workspace, absolute outside it", () => {
    expect(displayPath("/work/app", "/work/app/src/a.ts")).toBe("src/a.ts");
    expect(displayPath("/work/app/", "/work/app/src/a.ts")).toBe("src/a.ts");
    expect(displayPath("/work/app", "/work/application/a.ts")).toBe("/work/application/a.ts");
    expect(displayPath(null, "/tmp/a.ts")).toBe("/tmp/a.ts");
  });

  it("quotes @-mentions that contain spaces or quotes", () => {
    expect(fileRef("/w", "/w/src/a.ts")).toBe("@src/a.ts");
    expect(fileRef("/w", "/w/my docs/notes.md")).toBe('@"my docs/notes.md"');
    expect(fileRef("/w", '/w/say "hi".txt')).toBe('@"say \\"hi\\".txt"');
    expect(fileRef("/w", "/w/back\\slash.txt")).toBe('@"back\\\\slash.txt"');
  });

  it("adds line ranges in Claude Code's #L form", () => {
    expect(rangeRef(ctx())).toBe("@src/util.ts#L3-7");
    expect(rangeRef(ctx({ fromLine: 12, toLine: 12 }))).toBe("@src/util.ts#L12");
  });
});

describe("claude prompts: content", () => {
  it("fences code with more backticks than it contains", () => {
    expect(fence("a\n", "ts")).toBe("```ts\na\n```");
    expect(fence("x = `${y}`", "js")).toBe("```js\nx = `${y}`\n```");
    expect(fence("md with ``` inside")).toBe("````\nmd with ``` inside\n````");
  });

  it("builds each action's prompt with the reference and the code", () => {
    const explain = buildPrompt("explain", ctx());
    expect(explain).toContain("@src/util.ts#L3-7 (lines 3-7)");
    expect(explain).toContain("```typescript\nconst double");
    expect(buildPrompt("tests", ctx())).toMatch(/^Write tests for the code in @src\/util.ts#L3-7/);
    // "Ask" leaves room for your question.
    expect(buildPrompt("ask", ctx())).toMatch(/```\n\n$/);
  });

  it("puts the diagnostics into a fix prompt", () => {
    const p = buildPrompt(
      "fix",
      ctx({ fromLine: 5, toLine: 5, diagnostics: [{ line: 5, col: 9, severity: "error", message: "Cannot find name 'y'.\n", source: "ts" }] }),
    );
    expect(p).toContain("Fix this problem in @src/util.ts#L5 (line 5):");
    expect(p).toContain("- error at line 5:9 (ts): Cannot find name 'y'.");
    expect(buildPrompt("fix", ctx({ diagnostics: [] }))).toMatch(/^Find and fix the problem/);
  });

  it("leaves big selections to the reference instead of pasting them", () => {
    const big = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    const p = buildPrompt("explain", ctx({ text: big, fromLine: 1, toLine: 200 }));
    expect(p).not.toContain("```");
    expect(p).toContain("@src/util.ts#L1-200");
    expect(quickExplainPrompt(ctx({ text: big }))).toContain("read those lines from the file");
  });

  it("asks the quick model for a short answer about the snippet", () => {
    const p = quickExplainPrompt(ctx());
    expect(p).toContain("@src/util.ts#L3-7");
    expect(p).toMatch(/at most 150 words/);
    expect(p).toContain("const double");
  });
});

describe("claude prompts: typing into the terminal", () => {
  it("strips control characters so a selection can't escape the paste", () => {
    const evil = "ok\x1b[201~\x03rm -rf /\x07\r\nnext\ttab\x7f";
    expect(sanitizeForPty(evil)).toBe("ok[201~rm -rf /\nnext\ttab");
    expect(bracketedPaste(evil)).toBe("\x1b[200~ok[201~rm -rf /\nnext\ttab\x1b[201~");
    // Exactly one end marker: the one we add.
    expect(bracketedPaste(evil).split("\x1b[201~").length).toBe(2);
  });

  it("keeps ordinary text, unicode included", () => {
    expect(sanitizeForPty("naïve → ✓\n")).toBe("naïve → ✓\n");
  });

  it("launches the configured command, quoted, with --continue to resume", () => {
    expect(launchCommand("claude", false)).toBe("exec claude");
    expect(launchCommand("/opt/homebrew/bin/claude", true)).toBe("exec /opt/homebrew/bin/claude --continue");
    expect(launchCommand("/Users/me/My Tools/claude", false)).toBe("exec '/Users/me/My Tools/claude'");
    expect(launchCommand("", false)).toBe("exec claude");
    expect(launchCommand("claude", true, true)).toBe("& 'claude' --continue; exit");
    expect(launchCommand("C:/Users/O'Neil/claude.cmd", false, true)).toBe("& 'C:/Users/O''Neil/claude.cmd'; exit");
    // Connected to Perihelion as its IDE.
    expect(launchCommand("claude", true, false, true)).toBe("exec claude --continue --ide");
    expect(launchCommand("claude", false, true, true)).toBe("& 'claude' --ide; exit");
  });
});

describe("claude stream-json", () => {
  const fixture = fixtureText.split("\n").filter(Boolean);

  it("parses a real run from Claude Code 2.1 (partial messages on)", () => {
    const p = new StreamParser();
    const texts: string[] = [];
    for (const line of fixture) if (p.push(line)) texts.push(p.state.text);
    expect(p.state.text).toBe("It's an arrow function that takes a number and returns it doubled.");
    expect(p.state.done).toBe(true);
    expect(p.state.error).toBeNull();
    expect(p.state.model).toBe("claude-haiku-4-5-20251001");
    // It streamed: the text grew in steps, and wasn't doubled by the final message.
    expect(new Set(texts).size).toBeGreaterThan(3);
  });

  it("uses whole messages when nothing streamed, separating turns", () => {
    const p = new StreamParser();
    p.push(JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: "Let me look." }, { type: "tool_use", name: "Read", input: { file_path: "/w/src/a.ts" } }] } }));
    expect(p.state.status).toBe("Reading a.ts…");
    p.push(JSON.stringify({ type: "assistant", message: { id: "m2", content: [{ type: "text", text: "It doubles x." }] } }));
    expect(p.state.text).toBe("Let me look.\n\nIt doubles x.");
    expect(p.state.status).toBeNull();
  });

  it("separates streamed messages too", () => {
    const p = new StreamParser();
    const ev = (event: object) => JSON.stringify({ type: "stream_event", event });
    p.push(ev({ type: "message_start", message: { id: "a" } }));
    p.push(ev({ type: "content_block_delta", delta: { type: "text_delta", text: "First." } }));
    p.push(ev({ type: "content_block_start", content_block: { type: "tool_use", name: "Grep" } }));
    expect(p.state.status).toBe("Searching…");
    p.push(ev({ type: "message_start", message: { id: "b" } }));
    p.push(ev({ type: "content_block_delta", delta: { type: "text_delta", text: "Second." } }));
    p.push(JSON.stringify({ type: "assistant", message: { id: "b", content: [{ type: "text", text: "Second." }] } }));
    expect(p.state.text).toBe("First.\n\nSecond.");
  });

  it("ignores noise and unknown events", () => {
    const p = new StreamParser();
    expect(p.push("Warning: something on stdout")).toBe(false);
    expect(p.push("")).toBe(false);
    expect(p.push(JSON.stringify({ type: "brand_new_event", x: 1 }))).toBe(false);
    expect(p.push("[1,2]")).toBe(false);
  });

  it("reports errors from the result and from a failed exit", () => {
    const p = new StreamParser();
    p.push(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, result: "" }));
    expect(p.state.error).toBe("Claude stopped (error_during_execution)");

    const q = new StreamParser();
    q.finish(1, "Error: Invalid API key · Please run /login");
    expect(q.state.error).toMatch(/isn't logged in/);
    expect(explainFailure("", null)).toBe("Claude stopped.");
    expect(explainFailure("boom\n", 2)).toBe("boom");
  });

  it("falls back to the result text if no message text arrived", () => {
    const p = new StreamParser();
    p.push(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Done." }));
    expect(p.state.text).toBe("Done.");
    p.finish(0, "");
    expect(p.state.error).toBeNull();
  });

  it("describes tool calls briefly", () => {
    expect(describeTool("Glob", { pattern: "**/*.ts" })).toBe("Finding **/*.ts…");
    expect(describeTool("WebFetch", {})).toBe("Using WebFetch…");
  });
});

describe("claude markdown", () => {
  it("parses inline code, bold, italic and links", () => {
    expect(parseInline("Use `map` with **care** and *style*, see [docs](https://x.dev).")).toEqual([
      { kind: "text", text: "Use " },
      { kind: "code", text: "map" },
      { kind: "text", text: " with " },
      { kind: "bold", text: "care" },
      { kind: "text", text: " and " },
      { kind: "italic", text: "style" },
      { kind: "text", text: ", see " },
      { kind: "link", text: "docs", url: "https://x.dev" },
      { kind: "text", text: "." },
    ]);
  });

  it("parses headings, lists, paragraphs and code", () => {
    const blocks = parseMarkdown("## What it does\nIt doubles.\n\n- one\n- two\n  more\n\n1. first\n\n```ts\nx * 2\n```");
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "para", "list", "list", "code"]);
    const list = blocks[2];
    expect(list.kind === "list" && list.items.length).toBe(2);
    expect(list.kind === "list" && list.items[1].map((i) => i.text).join("")).toBe("two more");
    expect(blocks[3].kind === "list" && blocks[3].ordered).toBe(true);
    expect(blocks[4]).toEqual({ kind: "code", lang: "ts", text: "x * 2" });
  });

  it("renders a half-streamed code fence as code so far", () => {
    expect(parseMarkdown("Look:\n```py\nprint(1)\npri")).toEqual([
      { kind: "para", inlines: [{ kind: "text", text: "Look:" }] },
      { kind: "code", lang: "py", text: "print(1)\npri" },
    ]);
  });

  it("parses images, and a link whose text is an image (a README badge)", () => {
    expect(parseInline('See ![the logo](img/logo.png "Logo") and [![build](https://ci/badge.svg)](https://ci/run).')).toEqual([
      { kind: "text", text: "See " },
      { kind: "image", text: "the logo", url: "img/logo.png" },
      { kind: "text", text: " and " },
      { kind: "link", text: "build", url: "https://ci/run" },
      { kind: "text", text: "." },
    ]);
  });

  it("parses quotes, rules and tables", () => {
    const blocks = parseMarkdown("> **Note**\n> two\n>\n> - a\n\n---\n\n| Name | Size |  |\n|:-----|-----:|:-:|\n| a \\| b | `1` |\n| c |\n\nafter");
    expect(blocks.map((b) => b.kind)).toEqual(["quote", "rule", "table", "para"]);
    expect(blocks[0].kind === "quote" && blocks[0].blocks.map((b) => b.kind)).toEqual(["para", "list"]);
    expect(blocks[2]).toEqual({
      kind: "table",
      align: ["left", "right", "center"],
      head: [[{ kind: "text", text: "Name" }], [{ kind: "text", text: "Size" }], []],
      rows: [
        [[{ kind: "text", text: "a | b" }], [{ kind: "code", text: "1" }], []],
        [[{ kind: "text", text: "c" }], [], []],
      ],
    });
  });

  it("keeps a line with a pipe but no separator row as text", () => {
    expect(parseMarkdown("a | b\nc").map((b) => b.kind)).toEqual(["para"]);
  });

  it("keeps HTML in the text as text", () => {
    expect(parseMarkdown("<img src=x onerror=alert(1)>")).toEqual([
      { kind: "para", inlines: [{ kind: "text", text: "<img src=x onerror=alert(1)>" }] },
    ]);
  });
});

describe("Perihelion as Claude Code's IDE", () => {
  const sel: Selection = { filePath: "/w/src/a.ts", text: "x", selection: { start: { line: 2, character: 4 }, end: { line: 2, character: 5 }, isEmpty: false } };
  function fakeEditor(over: Partial<IdeEditor> = {}): IdeEditor & { diffs: string[] } {
    const diffs: string[] = [];
    return {
      diffs,
      root: () => "/w",
      selection: () => sel,
      openEditors: () => [{ path: "/w/src/a.ts", active: true, dirty: true, language: "typescript" }],
      diagnostics: () => [
        { path: "/w/src/a.ts", line: 3, col: 5, severity: "error", message: "Cannot find name 'y'", source: "ts" },
        { path: "/w/src/b.ts", line: 1, col: 1, severity: "warning", message: "unused" },
      ],
      openFile: async () => {},
      save: async () => true,
      showDiff: async (tab, path, text) => (diffs.push(`${tab}:${path}`), text + "// edited\n"),
      closeDiff: () => true,
      closeAllDiffs: () => 2,
      ...over,
    };
  }
  const call = (e: IdeEditor, name: string, args: Record<string, unknown> = {}) => handleMessage(e, { id: 1, method: "tools/call", params: { name, arguments: args } }, null, () => {});
  const textOf = (r: unknown) => ((r as { result: { content: { text: string }[] } }).result.content).map((c) => c.text);

  it("answers the handshake and lists the tools Claude uses", async () => {
    const e = fakeEditor();
    const init = (await handleMessage(e, { id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } }, null, () => {})) as { result: { protocolVersion: string; capabilities: unknown } };
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.capabilities).toEqual({ tools: { listChanged: false } });
    const list = (await handleMessage(e, { id: 1, method: "tools/list" }, null, () => {})) as { result: { tools: { name: string }[] } };
    expect(list.result.tools.map((t) => t.name)).toEqual(expect.arrayContaining(["openDiff", "close_tab", "closeAllDiffTabs", "getDiagnostics", "openFile"]));
    let connected = 0;
    expect(await handleMessage(e, { method: "ide_connected", params: { pid: 1 } }, null, () => connected++)).toBeNull();
    expect(connected).toBe(1);
    const bad = (await handleMessage(e, { id: 2, method: "nope" }, null, () => {})) as { error: { code: number } };
    expect(bad.error.code).toBe(-32601);
  });

  it("openDiff: FILE_SAVED with the text you kept, DIFF_REJECTED, or TAB_CLOSED", async () => {
    const e = fakeEditor();
    expect(textOf(await call(e, "openDiff", { old_file_path: "/w/a.ts", new_file_path: "/w/a.ts", new_file_contents: "new\n", tab_name: "t1" }))).toEqual(["FILE_SAVED", "new\n// edited\n"]);
    expect(e.diffs).toEqual(["t1:/w/a.ts"]);
    expect(textOf(await call(fakeEditor({ showDiff: async () => null }), "openDiff", { new_file_path: "/w/a.ts", tab_name: "t" }))).toEqual(["DIFF_REJECTED"]);
    expect(textOf(await call(fakeEditor({ showDiff: async () => "closed" }), "openDiff", { new_file_path: "/w/a.ts", tab_name: "t" }))).toEqual(["TAB_CLOSED"]);
    expect(textOf(await call(e, "close_tab", { tab_name: "t1" }))).toEqual(["TAB_CLOSED"]);
    expect(textOf(await call(e, "closeAllDiffTabs"))).toEqual(["CLOSED_2_DIFF_TABS"]);
  });

  it("getDiagnostics: Perihelion's problems in Claude's shape, 0-based, per file", async () => {
    const all = JSON.parse(textOf(await call(fakeEditor(), "getDiagnostics"))[0]);
    expect(all).toHaveLength(2);
    expect(all[0]).toEqual({ uri: "file:///w/src/a.ts", diagnostics: [{ message: "Cannot find name 'y'", severity: "Error", source: "ts", range: { start: { line: 2, character: 4 }, end: { line: 2, character: 4 } } }] });
    const one = JSON.parse(textOf(await call(fakeEditor(), "getDiagnostics", { uri: "file:///w/src/c.ts" }))[0]);
    expect(one).toEqual([{ uri: "file:///w/src/c.ts", diagnostics: [] }]);
  });

  it("tells Claude about the selection, the open files and the folder", async () => {
    const e = fakeEditor();
    expect(JSON.parse(textOf(await call(e, "getCurrentSelection"))[0])).toMatchObject({ success: true, filePath: "/w/src/a.ts", text: "x" });
    expect(JSON.parse(textOf(await call(e, "getOpenEditors"))[0]).tabs[0]).toMatchObject({ uri: "file:///w/src/a.ts", isActive: true, isDirty: true });
    expect(JSON.parse(textOf(await call(e, "getWorkspaceFolders"))[0])).toMatchObject({ rootPath: "/w" });
    expect(JSON.parse(textOf(await call(e, "checkDocumentDirty", { filePath: "/w/src/a.ts" }))[0])).toMatchObject({ isDirty: true });
    expect(selectionChanged(sel)).toMatchObject({ method: "selection_changed", params: { filePath: "/w/src/a.ts", fileUrl: "file:///w/src/a.ts" } });
    expect(atMentioned("/w/a.ts", 2, 4)).toEqual({ jsonrpc: "2.0", method: "at_mentioned", params: { filePath: "/w/a.ts", lineStart: 2, lineEnd: 4 } });
  });

  it("file URIs, also Windows paths and spaces", () => {
    expect(fileUri("/Users/me/My Proj/a.ts")).toBe("file:///Users/me/My%20Proj/a.ts");
    expect(fileUri("C:/Users/me/a.ts")).toBe("file:///C:/Users/me/a.ts");
    expect(uriPath("file:///C:/Users/me/a.ts")).toBe("C:/Users/me/a.ts");
    expect(uriPath("file:///Users/me/My%20Proj/a.ts")).toBe("/Users/me/My Proj/a.ts");
  });
});
