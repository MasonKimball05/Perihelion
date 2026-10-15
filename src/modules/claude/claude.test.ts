// Tests for the Claude module's pure parts: prompt building and stream-json parsing.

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

  it("keeps HTML in the text as text", () => {
    expect(parseMarkdown("<img src=x onerror=alert(1)>")).toEqual([
      { kind: "para", inlines: [{ kind: "text", text: "<img src=x onerror=alert(1)>" }] },
    ]);
  });
});
