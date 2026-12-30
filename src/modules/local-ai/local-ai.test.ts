import { describe, expect, it } from "vitest";
import { SELF_CHECK, TEXT_TOOL_CALL, Conversation, similarText, toolCallLimit, type SavedConversation, type ChatChunk, type ChatFn, type ChatRequest, type Item, type ToolHost } from "./agent";
import { applyEdit, tidyWhitespace, testTarget, fileFilter, globMatch, insideRoot, runAttempt, skipsApproval, lineDiff, numberLines, parseArgs, resolvePath, writeRule } from "./tools";
import { localPrompt } from "./prompts";
import { clock, tokens } from "./usage";
import { handoffPrompt } from "./handoff";
import TEMPLATE from "./QWEN.template.md?raw";
import { chooseCheck, chooseTests, outcome, relevantLines, testReport, type CheckOutcome } from "./check";
import { shortCommand } from "./CheckRow";
import { editorContext, type EditorSnapshot } from "./editorContext";
import { shouldSuggest, trimSuggestion } from "./inline";
import { emptyStore, MAX_CONVERSATIONS, parseStore, remove, titleOf, upsert } from "./conversations";
import { parseReview, rejectionNotes, reviewContext, reviewFix, reviewPrompt, type Review } from "./review";

describe("tidyWhitespace", () => {
  it("drops trailing spaces from the model's code and ends the file with a newline", () => {
    expect(tidyWhitespace("a.py", "def f():  \n    \n    return 1   ", true)).toBe("def f():\n\n    return 1\n");
    expect(tidyWhitespace("a.py", "x = 1\n", true)).toBe("x = 1\n");
    // An edit's new_text: inner lines only; its end joins the rest of the file.
    expect(tidyWhitespace("a.ts", "a;  \nb;", false)).toBe("a;\nb;");
    expect(tidyWhitespace("w.py", "a = 1 \r\nb = 2\r\n", true)).toBe("a = 1\r\nb = 2\r\n".replace(" \r", "\r"));
  });
  it("leaves Markdown and unknown files alone", () => {
    expect(tidyWhitespace("README.md", "line one  \nline two", true)).toBe("line one  \nline two");
    expect(tidyWhitespace("notes.txt", "x  ", true)).toBe("x  ");
  });
  it("applies to what the model writes", async () => {
    const { host, files } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat } = script(call("write_file", { path: "t.py", content: "def t():   \n    pass" }), call("edit_file", { path: "a.py", old_text: "x = 1", new_text: "x = 2  \ny = 3" }), say("Done"));
    const c = new Conversation(chat, () => host, settings(true));
    await c.send("go");
    expect(files["/proj/t.py"]).toBe("def t():\n    pass\n");
    expect(files["/proj/a.py"]).toBe("x = 2\ny = 3\n");
  });
});

describe("parseArgs", () => {
  it("accepts the other names models use for our parameters", () => {
    expect(parseArgs({ file_path: "a.py" }).path).toBe("a.py");
    expect(parseArgs('{"file_path":"a.py","old_string":"x","new_string":"y"}')).toMatchObject({ path: "a.py", old_text: "x", new_text: "y" });
    expect(parseArgs({ pattern: "foo" }).query).toBe("foo");
    // Our own names win when both are there.
    expect(parseArgs({ path: "real.py", file_path: "other.py" }).path).toBe("real.py");
    expect(parseArgs("not json")).toEqual({});
  });
});

describe("resolvePath", () => {
  it("keeps paths inside the folder", () => {
    expect(resolvePath("/Users/m/proj", "src/a.py")).toEqual({ ok: true, path: "/Users/m/proj/src/a.py", rel: "src/a.py" });
    expect(resolvePath("/Users/m/proj/", "./src//a.py")).toMatchObject({ ok: true, path: "/Users/m/proj/src/a.py" });
    expect(resolvePath("/Users/m/proj", "/Users/m/proj/x.lisp")).toMatchObject({ ok: true, rel: "x.lisp" });
  });
  it("refuses to leave it", () => {
    for (const p of ["../secret", "src/../../x", "/etc/passwd", "~/x", "C:\\Windows\\x", "", "  ", 3, null]) {
      expect(resolvePath("/Users/m/proj", p).ok, String(p)).toBe(false);
    }
  });
  it("works with Windows folders", () => {
    expect(resolvePath("C:\\Users\\Admin\\Lisp-Project", "src\\main.lisp")).toEqual({
      ok: true,
      path: "C:\\Users\\Admin\\Lisp-Project\\src\\main.lisp",
      rel: "src/main.lisp",
    });
    expect(resolvePath("C:\\Users\\Admin\\Lisp-Project", "C:\\Users\\Admin\\Lisp-Project\\a.lisp")).toMatchObject({ ok: true, rel: "a.lisp" });
    expect(resolvePath("C:\\Users\\Admin\\Lisp-Project", "D:\\x").ok).toBe(false);
  });
});

describe("tools helpers", () => {
  it("parses arguments given as an object or a JSON string", () => {
    expect(parseArgs({ path: "a" })).toEqual({ path: "a" });
    expect(parseArgs('{"path":"a"}')).toEqual({ path: "a" });
    expect(parseArgs("nope")).toEqual({});
    expect(parseArgs(["x"])).toEqual({});
  });

  it("numbers lines and says when there's more", () => {
    expect(numberLines("a\nb\n")).toBe("1| a\n2| b");
    expect(numberLines("a\nb\nc", 2, 2)).toBe("2| b");
    expect(numberLines("1\n2\n3\n4", 1, undefined, 2)).toContain("start_line=3");
    expect(numberLines("")).toBe("(empty file)");
  });

  it("filters files by substring or glob", () => {
    const files = ["src/a.py", "src/b.ts", "tests/test_a.py", "README.md"];
    expect(files.filter(fileFilter("*.py"))).toEqual(["src/a.py", "tests/test_a.py"]);
    expect(files.filter(fileFilter("src/"))).toEqual(["src/a.py", "src/b.ts"]);
    expect(files.filter(fileFilter("src/**/*.ts"))).toEqual(["src/b.ts"]);
    expect(files.filter(fileFilter(undefined))).toHaveLength(4);
  });

  it("applies an edit only when the text is found once", () => {
    expect(applyEdit("a\nb\nc\n", "b", "B")).toEqual({ ok: true, text: "a\nB\nc\n" });
    expect(applyEdit("x x", "x", "y")).toMatchObject({ ok: false, error: expect.stringContaining("more than once") });
    expect(applyEdit("abc", "zzz", "y")).toMatchObject({ ok: false, error: expect.stringContaining("not found") });
    expect(applyEdit("abc", "", "y").ok).toBe(false);
  });

  it("keeps a file's CRLF line endings", () => {
    expect(applyEdit("(defun f ()\r\n  1)\r\n", "  1)\n", "  2)\n")).toEqual({ ok: true, text: "(defun f ()\r\n  2)\r\n" });
  });

  it("diffs lines with context", () => {
    const d = lineDiff("1\n2\n3\n4\n5\n6\n7\n8", "1\n2\n3\n4\nFIVE\n6\n7\n8", 1);
    expect(d).toEqual([
      { kind: "same", text: "4" },
      { kind: "del", text: "5" },
      { kind: "add", text: "FIVE" },
      { kind: "same", text: "6" },
    ]);
    expect(lineDiff("", "new").filter((x) => x.kind === "add")).toEqual([{ kind: "add", text: "new" }]);
  });
});

describe("prompts", () => {
  const ctx = { root: "/p", path: "/p/src/main.lisp", fromLine: 3, toLine: 4, text: "(defun f ()\n  1)", language: "commonlisp" };
  it("puts the code inline for a local model", () => {
    const p = localPrompt("explain", ctx);
    expect(p).toContain("src/main.lisp (lines 3-4)");
    expect(p).toContain("```commonlisp\n(defun f ()\n  1)\n```");
  });
  it("lists problems for fix", () => {
    const p = localPrompt("fix", { ...ctx, diagnostics: [{ line: 3, col: 1, severity: "error", message: "unbalanced parens" }] });
    expect(p).toContain("Fix this problem");
    expect(p).toContain("error at line 3:1: unbalanced parens");
  });
  it("leaves ask open for a question", () => {
    expect(localPrompt("ask", ctx).endsWith("\n\n")).toBe(true);
  });
});

// ---------------- the conversation loop, with a fake Ollama ----------------

/** A fake ChatFn: each call answers with the next scripted reply. */
function script(...replies: (ChatChunk[] | Error)[]) {
  const requests: ChatRequest[] = [];
  const chat: ChatFn = (req, onChunk) => {
    requests.push(JSON.parse(JSON.stringify(req)));
    const reply = replies.shift();
    return {
      done: (async () => {
        if (!reply) throw new Error("no more scripted replies");
        if (reply instanceof Error) throw reply;
        for (const c of reply) onChunk(c);
      })(),
      cancel: () => {},
    };
  };
  return { chat, requests };
}

const say = (text: string): ChatChunk[] => [{ message: { content: text } }, { done: true, eval_count: 10, eval_duration: 1e9 }];
const call = (name: string, args: Record<string, unknown>): ChatChunk[] => [{ message: { content: "", tool_calls: [{ function: { name, arguments: args } }] } }, { done: true }];

function fakeHost(files: Record<string, string>, opts: { dirty?: string[]; links?: Record<string, string> } = {}) {
  const written: string[] = [];
  const host: ToolHost = {
    root: "/proj",
    listFiles: async () => Object.keys(files).map((p) => p.slice("/proj/".length)),
    readText: async (p) => files[p] ?? null,
    // Symlinks: { "/proj/link/x": "/elsewhere/x" } style, via opts.links.
    realPath: async (p) => {
      for (const [from, to] of Object.entries(opts.links ?? {})) if (p === from || p.startsWith(from + "/")) return to + p.slice(from.length);
      return p;
    },
    search: async (q) =>
      Object.entries(files).flatMap(([p, t]) =>
        t.split("\n").flatMap((line, i) => (line.includes(q) ? [{ path: p.slice(6), line: i + 1, text: line }] : [])),
      ),
    writeText: async (p, t) => {
      files[p] = t;
      written.push(p);
    },
    hasUnsavedEdits: (p) => !!opts.dirty?.includes(p),
    afterWrite: () => {},
  };
  return { host, files, written };
}

// The self-check (SELF_CHECK) adds a round; most tests script exact rounds, so it's off unless a test turns it on.
const settings = (autoApproveEdits = false, selfCheck = false) => () => ({ model: "qwen3-coder:30b", contextLength: 0, approval: { approve: autoApproveEdits ? ("all" as const) : ("ask" as const), askFor: "", skipFor: "" }, selfCheck });
const kinds = (items: Item[]) => items.map((i) => (i.kind === "tool" ? `tool:${i.name}:${i.status}` : i.kind));

describe("Conversation", () => {
  it("streams a plain answer", async () => {
    const { chat, requests } = script(say("Hello!"));
    const c = new Conversation(chat, () => fakeHost({}).host, settings());
    await c.send("hi");
    expect(kinds(c.items)).toEqual(["user", "assistant"]);
    const a = c.items[1] as Extract<Item, { kind: "assistant" }>;
    expect(a.text).toBe("Hello!");
    expect(a.stats).toBe("10 tokens · 10.0 tok/s");
    expect(requests[0].tools?.length).toBe(5);
    expect(requests[0].messages[0].role).toBe("system");
    expect(c.busy).toBe(false);
  });

  it("reads, then edits after approval, then answers", async () => {
    const { host, files } = fakeHost({ "/proj/main.lisp": "(print \"hi\")\n" });
    const { chat, requests } = script(
      call("read_file", { path: "main.lisp" }),
      call("edit_file", { path: "main.lisp", old_text: '"hi"', new_text: '"Hello, World!"' }),
      say("Done: it now prints Hello, World!"),
    );
    const c = new Conversation(chat, () => host, settings());
    const sent = c.send("make it print hello world");
    // Wait for the edit to ask for approval.
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    const waiting = c.items.find((i) => i.kind === "tool" && i.status === "waiting")!;
    expect(files["/proj/main.lisp"]).toBe('(print "hi")\n'); // nothing written yet
    c.answer(waiting.id, true);
    await sent;
    expect(files["/proj/main.lisp"]).toBe('(print "Hello, World!")\n');
    expect(kinds(c.items)).toEqual(["user", "tool:read_file:done", "tool:edit_file:done", "assistant"]);
    // The read result went back to the model with line numbers.
    expect(last(requests[1].messages)).toMatchObject({ role: "tool", tool_name: "read_file", content: '1| (print "hi")' });
    expect(last(requests[2].messages)).toMatchObject({ role: "tool", content: "Edited main.lisp." });
  });

  it("writes nothing when an edit is rejected", async () => {
    const { host, written } = fakeHost({ "/proj/a.txt": "one" });
    const { chat, requests } = script(call("write_file", { path: "a.txt", content: "two" }), say("OK, left it alone."));
    const c = new Conversation(chat, () => host, settings());
    const sent = c.send("change it");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    c.answer(c.items.find((i) => i.kind === "tool")!.id, false);
    await sent;
    expect(written).toEqual([]);
    expect(last(requests[1].messages)?.content).toContain("rejected");
  });

  it("won't follow a symlink out of the project", async () => {
    const { host, written } = fakeHost({ "/home/me/.ssh/id_ed25519": "SECRET" }, { links: { "/proj/docs/ref": "/home/me" } });
    const { chat, requests } = script(
      call("read_file", { path: "docs/ref/.ssh/id_ed25519" }),
      call("write_file", { path: "docs/ref/evil.sh", content: "x" }),
      say("Couldn't."),
    );
    const c = new Conversation(chat, () => host, settings(true));
    await c.send("read the key");
    expect(last(requests[1].messages)?.content).toContain("outside the project");
    expect(JSON.stringify(requests)).not.toContain("SECRET");
    expect(written).toEqual([]);
  });

  it("never writes inside .git, and always asks about .perihelion even with auto-approve", async () => {
    const { host, files, written } = fakeHost({});
    const { chat, requests } = script(
      call("write_file", { path: ".git/hooks/pre-commit", content: "rm -rf ~" }),
      call("write_file", { path: ".perihelion/run.json", content: "[]" }),
      say("Done."),
    );
    const c = new Conversation(chat, () => host, settings(true));
    const sent = c.send("set things up");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    expect(last(requests[1].messages)?.content).toContain(".git");
    expect(written).toEqual([]); // auto-approve didn't apply to .perihelion
    c.answer(c.items.find((i) => i.kind === "tool" && i.status === "waiting")!.id, true);
    await sent;
    expect(Object.keys(files)).toEqual(["/proj/.perihelion/run.json"]);
  });

  it("writes nothing if the file changed while waiting for approval", async () => {
    const { host, files, written } = fakeHost({ "/proj/a.py": "one\n" });
    const { chat, requests } = script(call("edit_file", { path: "a.py", old_text: "one", new_text: "two" }), say("OK."));
    const c = new Conversation(chat, () => host, settings());
    const sent = c.send("change it");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    files["/proj/a.py"] = "one\nyour new line\n"; // you saved something meanwhile
    c.answer(c.items.find((i) => i.kind === "tool")!.id, true);
    await sent;
    expect(written).toEqual([]);
    expect(files["/proj/a.py"]).toBe("one\nyour new line\n");
    expect(last(requests[1].messages)?.content).toContain("changed while");
  });

  it("stops after MAX_STEPS tool calls, counting calls rather than replies", async () => {
    const { host } = fakeHost({ "/proj/a.txt": "a" });
    const many = (n: number): ChatChunk[] => [
      { message: { content: "", tool_calls: Array.from({ length: n }, () => ({ function: { name: "read_file", arguments: { path: "a.txt" } } })) } },
      { done: true },
    ];
    const { chat } = script(many(20), many(20), say("never reached"));
    const c = new Conversation(chat, () => host, settings());
    await c.send("go");
    expect(c.items.filter((i) => i.kind === "tool").length).toBe(30);
    expect(last(c.items)).toMatchObject({ kind: "note" });
  });

  it("uses the tool-call limit from settings", async () => {
    const { host } = fakeHost({ "/proj/a.txt": "a" });
    const many: ChatChunk[] = [{ message: { content: "", tool_calls: Array.from({ length: 8 }, () => ({ function: { name: "read_file", arguments: { path: "a.txt" } } })) } }, { done: true }];
    const { chat } = script(many, say("never reached"));
    const c = new Conversation(chat, () => host, () => ({ ...settings()(), maxToolCalls: 5 }));
    await c.send("go");
    expect(c.items.filter((i) => i.kind === "tool").length).toBe(5);
    expect(last(c.items)).toMatchObject({ kind: "note", text: expect.stringContaining("after 5 tool calls") });
    expect([toolCallLimit(undefined), toolCallLimit(0), toolCallLimit(9999), toolCallLimit(12.4), toolCallLimit(NaN)]).toEqual([30, 1, 500, 12, 30]);
  });

  it("applies without asking when auto-approve is on", async () => {
    const { host, files } = fakeHost({});
    const { chat } = script(call("write_file", { path: "src/new.py", content: "print(1)\n" }), say("Created."));
    const c = new Conversation(chat, () => host, settings(true));
    await c.send("make a file");
    expect(files["/proj/src/new.py"]).toBe("print(1)\n");
  });

  it("refuses paths outside the folder and files with unsaved edits", async () => {
    const { host, written } = fakeHost({ "/proj/open.py": "x" }, { dirty: ["/proj/open.py"] });
    const { chat, requests } = script(
      call("read_file", { path: "../../etc/passwd" }),
      call("write_file", { path: "open.py", content: "y" }),
      say("Sorry."),
    );
    const c = new Conversation(chat, () => host, settings(true));
    await c.send("go");
    expect(written).toEqual([]);
    expect(last(requests[1].messages)?.content).toMatch(/^Error: .*outside the project/);
    expect(last(requests[2].messages)?.content).toMatch(/unsaved changes/);
  });

  it("falls back to plain chat when the model has no tools", async () => {
    const { chat, requests } = script(new Error('registry.ollama.ai/library/gemma:2b does not support tools'), say("Plain answer"));
    const c = new Conversation(chat, () => fakeHost({}).host, settings());
    await c.send("hi");
    expect(c.toolsOff).toBe(true);
    expect(requests[1].tools).toBeUndefined();
    expect(kinds(c.items)).toEqual(["user", "note", "assistant"]);
  });

  it("asks again when Ollama can't read a tool call, twice at most", async () => {
    const bad = () => new Error("XML syntax error on line 4: element <function> closed by </parameter>");
    const { chat, requests } = script(bad(), say("Done"));
    const c = new Conversation(chat, () => fakeHost({}).host, settings());
    await c.send("hi");
    expect(requests).toHaveLength(2);
    expect(kinds(c.items)).toEqual(["user", "note", "assistant"]);

    const again = script(bad(), bad(), bad(), say("never reached"));
    const d = new Conversation(again.chat, () => fakeHost({}).host, settings());
    await d.send("hi");
    expect(again.requests).toHaveLength(3);
    expect(last(d.items)).toMatchObject({ kind: "error", text: expect.stringContaining("XML syntax error") });
  });

  it("asks again when the model writes its tool call as text", async () => {
    const { chat, requests } = script(say("Let me first look at the file.\n\n<function=list_files>\n</function>\n</tool_call>"), say("It already lowercases."));
    const c = new Conversation(chat, () => fakeHost({}).host, settings());
    await c.send("fix slugify");
    expect(requests).toHaveLength(2);
    expect(kinds(c.items)).toEqual(["user", "note", "assistant"]);
    expect(last(c.items)).toMatchObject({ kind: "assistant", text: "It already lowercases." });
    // Talking about tags in an answer is fine.
    expect(TEXT_TOOL_CALL.test("Use a <div> here.")).toBe(false);
  });

  it("checks its work against the request once before finishing, when it changed files", async () => {
    const { host, files } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat, requests } = script(
      call("edit_file", { path: "a.py", old_text: "x = 1", new_text: "x = 2" }),
      say("Done."),
      // Asked to check: it finds a missing case and fixes it, then says done again.
      call("edit_file", { path: "a.py", old_text: "x = 2", new_text: "x = 2\ny = 3" }),
      say("Covered: x in a.py, y in a.py."),
    );
    const c = new Conversation(chat, () => host, settings(true, true));
    await c.send("set x to 2 and add y = 3");
    expect(requests).toHaveLength(4);
    expect(String(requests[2].messages[requests[2].messages.length - 1].content)).toBe(SELF_CHECK);
    expect(files["/proj/a.py"]).toBe("x = 2\ny = 3\n");
    expect(c.items.filter((i) => i.kind === "note").map((i) => ("text" in i ? i.text : ""))).toContain("Asked it to check its work against the request before finishing.");
  });

  it("doesn't self-check a plain answer, or twice in one message", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const plain = script(say("x is 1."));
    const c = new Conversation(plain.chat, () => host, settings(true, true));
    await c.send("what is x?");
    expect(plain.requests).toHaveLength(1);

    const once = script(call("edit_file", { path: "a.py", old_text: "x = 1", new_text: "x = 2" }), say("Done."), call("edit_file", { path: "a.py", old_text: "x = 2", new_text: "x = 3" }), say("Fixed."));
    const d = new Conversation(once.chat, () => host, settings(true, true));
    await d.send("change x");
    expect(once.requests).toHaveLength(4); // one check, not a second after the fix
  });

  it("shows Ollama's errors", async () => {
    const { chat } = script(new Error('model "nope" not found, try pulling it first'));
    const c = new Conversation(chat, () => fakeHost({}).host, settings());
    await c.send("hi");
    expect(last(c.items)).toMatchObject({ kind: "error", text: expect.stringContaining("try pulling it") });
    expect(c.busy).toBe(false);
  });

  it("stop rejects a waiting edit", async () => {
    const { host, written } = fakeHost({});
    const { chat } = script(call("write_file", { path: "a.txt", content: "x" }));
    const c = new Conversation(chat, () => host, settings());
    const sent = c.send("go");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    c.stop();
    await sent;
    expect(written).toEqual([]);
    expect(c.busy).toBe(false);
  });

  it("works as a plain chat with no folder open", async () => {
    const { chat, requests } = script(say("No files here."));
    const c = new Conversation(chat, () => null, settings());
    await c.send("hi");
    expect(requests[0].tools).toBeUndefined();
    expect(requests[0].messages[0].content).toContain("can't open files");
  });

  it("sends num_ctx when a context length is set", async () => {
    const { chat, requests } = script(say("ok"));
    const c = new Conversation(chat, () => null, () => ({ model: "m", contextLength: 32768, approval: { approve: "ask" as const, askFor: "", skipFor: "" } }));
    await c.send("hi");
    expect(requests[0].options).toEqual({ num_ctx: 32768 });
  });
});

async function until(cond: () => boolean, ms = 1000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function last<T>(a: T[]): T | undefined {
  return a[a.length - 1];
}

describe("path safety", () => {
  it("knows what's inside the project", () => {
    expect(insideRoot("/proj", "/proj/a.py")).toBe(true);
    expect(insideRoot("/proj/", "/proj")).toBe(true);
    expect(insideRoot("/proj", "/proj2/a.py")).toBe(false);
    expect(insideRoot("C:/Users/me/proj", "c:\\users\\me\\proj\\a.py")).toBe(true);
    expect(insideRoot("/proj", "/Proj/a.py", false)).toBe(false);
  });
  it("sorts files by what a model may write", () => {
    expect(writeRule(".git/hooks/pre-commit")).toBe("blocked");
    expect(writeRule("vendor/lib/.GIT/config")).toBe("blocked");
    expect(writeRule(".perihelion/run.json")).toBe("ask");
    expect(writeRule(".loom/run.json")).toBe("ask");
    expect(writeRule(".github/workflows/ci.yml")).toBe("ask");
    expect(writeRule("src/.gitignore")).toBe("ok");
  });
});

import { machineView } from "./machine";

describe("the PC's load", () => {
  const GB = 1e9;
  const res = {
    cpu_percent: 41.2,
    mem_used_bytes: 21.3 * GB,
    mem_total_bytes: 31.9 * GB,
    gpus: [{ name: "NVIDIA GeForce RTX 5070", util_percent: 97, mem_used_bytes: 11.6 * GB, mem_total_bytes: 12 * GB, temperature_c: 74 }],
  };
  it("shows the GPU, memory and how the model is split", () => {
    const v = machineView({ resources: res, loaded: [{ name: "qwen3-coder:30b", size: 25.4 * GB, size_vram: 10.5 * GB }] })!;
    expect(v.meters.map((m) => `${m.label} ${m.value} ${m.level}`)).toEqual([
      "GPU 97% ok", // busy is normal while it answers
      "VRAM 11.6/12.0 GB bad",
      "RAM 21.3/31.9 GB ok",
      "CPU 41% ok",
    ]);
    expect(v.notes).toEqual([{ text: "74°C", level: "ok" }]);
    expect(v.models[0]).toMatchObject({ text: "qwen3-coder:30b · 41% on GPU", level: "warn" });
    expect(v.models[0].title).toContain("14.9 GB in system RAM");
  });
  it("works without homebase (plain Ollama) and hides when there's nothing", () => {
    const v = machineView({ resources: null, loaded: [{ name: "qwen2.5-coder:14b", size: 9 * GB, size_vram: 9 * GB }] })!;
    expect(v.meters).toEqual([]);
    expect(v.models[0]).toMatchObject({ text: "qwen2.5-coder:14b · all on GPU", level: "ok" });
    expect(machineView({ resources: null, loaded: [] })).toBeNull();
    expect(machineView(null)).toBeNull();
  });
});

describe("queued messages", () => {
  it("sends queued messages in order once each answer finishes", async () => {
    const { chat, requests } = script(say("First answer."), say("Second answer."), say("Third answer."));
    const c = new Conversation(chat, () => fakeHost({}).host, settings());
    const first = c.send("one");
    c.enqueue("two");
    c.enqueue("three");
    expect(c.queued.map((q) => q.text)).toEqual(["two", "three"]);
    await first;
    await until(() => requests.length === 3 && !c.busy);
    expect(c.items.filter((i) => i.kind === "user").map((i) => (i as { text: string }).text)).toEqual(["one", "two", "three"]);
    expect(c.queued).toEqual([]);
  });

  it("sends at once when the model isn't busy, and lets you drop one", async () => {
    const { chat, requests } = script(say("Hi."));
    const c = new Conversation(chat, () => fakeHost({}).host, settings());
    c.enqueue("hello");
    expect(c.busy).toBe(true);
    c.enqueue("a");
    c.enqueue("b");
    c.unqueue(0);
    expect(c.queued.map((q) => q.text)).toEqual(["b"]);
    await until(() => requests.length >= 1);
    expect(requests[0].messages.map((m) => m.content)).toContain("hello");
  });

  it("Stop leaves the queue for you instead of sending it", async () => {
    const { chat, requests } = script(say("Started."), say("never sent"));
    const c = new Conversation(chat, () => fakeHost({}).host, settings());
    const first = c.send("one");
    c.enqueue("two");
    c.stop();
    await first;
    expect(requests.length).toBeLessThanOrEqual(1); // "two" never went
    expect(c.takeQueued()).toEqual(["two"]);
    expect(c.queued).toEqual([]);
  });
});

describe("queued messages after a failure", () => {
  it("doesn't send the next one into the same error", async () => {
    const { chat, requests } = script(new Error("model not found"), say("never sent"));
    const c = new Conversation(chat, () => fakeHost({}).host, settings());
    const first = c.send("one");
    c.enqueue("two");
    await first;
    expect(requests.length).toBe(1);
    expect(c.queued.map((q) => q.text)).toEqual(["two"]);
    expect(c.items.some((i) => i.kind === "note" && i.text.includes("waiting"))).toBe(true);
  });
});

describe("the activity record", () => {
  it("keeps each tool call's inputs and exactly what the model got back", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\ny = 2\n" });
    const { chat } = script(call("read_file", { path: "a.py", start_line: 2 }), say("Done."));
    const c = new Conversation(chat, () => host, settings());
    await c.send("read it");
    const tool = c.items.find((i) => i.kind === "tool") as Extract<Item, { kind: "tool" }>;
    expect(tool.args).toEqual({ path: "a.py", start_line: 2 });
    expect(tool.output).toBe("2| y = 2");
  });
});

describe("time and tokens", () => {
  it("adds up each request's tokens and times each message", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const read: ChatChunk[] = [{ message: { content: "", tool_calls: [{ function: { name: "read_file", arguments: { path: "a.py" } } }] } }, { done: true, prompt_eval_count: 500, eval_count: 20 }];
    const done: ChatChunk[] = [{ message: { content: "Done" } }, { done: true, prompt_eval_count: 540, eval_count: 3 }];
    const { chat } = script(read, done, say("Again"));
    let t = 1000;
    const c = new Conversation(chat, () => host, settings(), () => t);
    const sending = c.send("read it");
    expect(c.usage.since).toBe(1000);
    t = 4000;
    await sending;
    expect(c.usage).toMatchObject({ input: 1040, output: 23, requests: 2, workMs: 3000, since: 0, turn: { input: 1040, output: 23, ms: 3000 } });

    t = 5000;
    const next = c.send("again");
    t = 6000;
    await next;
    // say() reports no prompt count, and 10 written.
    expect(c.usage).toMatchObject({ input: 1040, output: 33, requests: 3, workMs: 4000, turn: { input: 0, output: 10, ms: 1000 } });
    c.reset();
    expect(c.usage.requests).toBe(0);
  });

  it("counts streamed pieces when Ollama never sends a final count", async () => {
    const { chat } = script([{ message: { content: "a" } }, { message: { content: "b" } }, { message: { thinking: "c" } }, { done: true }]);
    const c = new Conversation(chat, () => null, settings());
    await c.send("hi");
    expect(c.usage.output).toBe(3);
  });
});

describe("usage formatting", () => {
  it("formats the clock and token counts", () => {
    expect([clock(0), clock(65_000), clock(3_723_000)]).toEqual(["0:00", "1:05", "1:02:03"]);
    expect([tokens(950), tokens(1234), tokens(12_400), tokens(1_300_000)]).toEqual(["950", "1.2k", "12k", "1.3M"]);
  });
});

describe("Stop when something hangs", () => {
  it("goes idle at once, even if the stuck step never answers, and the next message works", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    // The file read never comes back.
    const read = host.readText;
    host.readText = (p) => (p.endsWith("a.py") ? new Promise(() => {}) : read(p));
    const { chat } = script(call("read_file", { path: "a.py" }), say("Fresh answer"));
    const c = new Conversation(chat, () => host, settings());
    void c.send("read it");
    await new Promise((r) => setTimeout(r, 10));
    expect(c.busy).toBe(true);
    c.stop();
    expect(c.busy).toBe(false);
    expect(c.usage.since).toBe(0);
    await c.send("try again");
    expect(c.busy).toBe(false);
    expect(c.items[c.items.length - 1]).toMatchObject({ kind: "assistant", text: "Fresh answer" });
  });

  it("a stopped stream that ends late doesn't touch the new message", async () => {
    let release!: () => void;
    const slow: ChatFn = (_req, onChunk) => ({
      done: new Promise<void>((r) => (release = () => (onChunk({ message: { content: "late" } }), r()))),
      cancel: () => {},
    });
    const c = new Conversation(slow, () => null, settings());
    void c.send("one");
    await new Promise((r) => setTimeout(r, 0));
    c.stop();
    const before = c.messages.length;
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(c.busy).toBe(false);
    expect(c.messages.length).toBe(before + 1); // its partial text, kept as the answer so far
  });
});

describe("saving and restoring", () => {
  it("brings a conversation back so the model can carry on", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat } = script(call("read_file", { path: "a.py" }), say("It sets x."));
    const c = new Conversation(chat, () => host, settings());
    await c.send("what's in a.py?");
    const saved = JSON.parse(JSON.stringify(c.snapshot()));

    const { chat: chat2, requests } = script(say("Still x = 1."));
    const d = new Conversation(chat2, () => host, settings());
    expect(d.restore(saved)).toBe(true);
    expect(kinds(d.items)).toEqual(kinds(c.items));
    expect(d.usage.requests).toBe(2);
    await d.send("and now?");
    // The model gets the whole earlier history.
    expect(requests[0].messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "assistant", "user"]);
    // New items don't reuse ids.
    expect(new Set(d.items.map((i) => i.id)).size).toBe(d.items.length);
  });

  it("marks what was mid-way as interrupted and answers the model's unanswered tool call", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat } = script(call("edit_file", { path: "a.py", old_text: "x = 1", new_text: "x = 2" }));
    const c = new Conversation(chat, () => host, settings());
    void c.send("change it");
    await new Promise((r) => setTimeout(r, 10));
    const waiting = c.items.find((i) => i.kind === "tool") as Extract<Item, { kind: "tool" }>;
    expect(waiting.status).toBe("waiting");
    const saved = JSON.parse(JSON.stringify(c.snapshot()));
    expect(saved.usage.since).toBe(0);
    // Whole file contents aren't saved, the diff is.
    expect(saved.items.find((i: Item) => i.kind === "tool").change).toMatchObject({ before: "", after: "" });

    const d = new Conversation(script().chat, () => host, settings());
    expect(d.restore(saved)).toBe(true);
    const tool = d.items.find((i) => i.kind === "tool") as Extract<Item, { kind: "tool" }>;
    expect(tool.status).toBe("error");
    expect(d.items[d.items.length - 1].kind).toBe("note");
    expect(d.messages[d.messages.length - 1]).toMatchObject({ role: "tool", tool_name: "edit_file" });
    expect(d.busy).toBe(false);
    expect(d.allowEdits).toBe(false);
  });

  it("refuses junk", () => {
    const c = new Conversation(script().chat, () => null, settings());
    expect(c.restore(null)).toBe(false);
    expect(c.restore({ version: 2, items: [], messages: [] })).toBe(false);
    expect(c.restore({ version: 1 })).toBe(false);
  });
});

describe("approval rules", () => {
  const rules = (approve: "ask" | "edits" | "all", askFor = "", skipFor = "") => ({ approve, askFor, skipFor });
  it("matches patterns the way people write them", () => {
    expect(globMatch("README.md", "*.md")).toBe(true);
    expect(globMatch("docs/guide/intro.md", "*.md")).toBe(true); // no "/": any folder
    expect(globMatch("docs/guide/intro.md", "docs/")).toBe(true);
    expect(globMatch("docs/guide/intro.md", "docs/**")).toBe(true);
    expect(globMatch("src/docs/a.md", "docs/")).toBe(false);
    expect(globMatch("src/a.ts", "src/*.ts")).toBe(true);
    expect(globMatch("src/x/a.ts", "src/*.ts")).toBe(false);
    expect(globMatch("src/x/a.ts", "src/**/*.ts")).toBe(true);
    expect(globMatch("src/a.ts", "src/**/*.ts")).toBe(true);
    expect(globMatch("web/package.json", "package.json")).toBe(true);
    expect(globMatch("a.min.js", "a.js")).toBe(false); // dots are literal
  });

  it("decides what waits for Apply", () => {
    expect(skipsApproval("src/a.ts", false, rules("ask"))).toBe(false);
    expect(skipsApproval("src/a.ts", false, rules("edits"))).toBe(true);
    expect(skipsApproval("src/new.ts", true, rules("edits"))).toBe(false);
    expect(skipsApproval("src/new.ts", true, rules("all"))).toBe(true);
    // skipFor beats the mode; askFor beats both, and "allow edits for this chat".
    expect(skipsApproval("docs/a.md", true, rules("ask", "", "docs/"))).toBe(true);
    expect(skipsApproval("package.json", false, rules("all", "package.json"))).toBe(false);
    expect(skipsApproval("package.json", false, rules("ask", "package.json", "*.json"), true)).toBe(false);
    // Folders that can run things always wait.
    expect(skipsApproval(".github/workflows/ci.yml", false, rules("all", "", "**"), true)).toBe(false);
  });

  it("is what the conversation uses", async () => {
    const { host, written } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat } = script(call("edit_file", { path: "a.py", old_text: "x = 1", new_text: "x = 2" }), say("Done."));
    const c = new Conversation(chat, () => host, () => ({ model: "m", contextLength: 0, approval: rules("edits") }));
    await c.send("change it");
    expect(written).toEqual(["/proj/a.py"]);
  });
});

describe("the project's instructions", () => {
  it("puts AGENTS.md and QWEN.md in the system prompt and says so", async () => {
    const { host } = fakeHost({ "/proj/AGENTS.md": "Never add dependencies.", "/proj/QWEN.md": "Small steps only." });
    const { chat, requests } = script(say("OK"));
    const c = new Conversation(chat, () => host, settings());
    await c.send("hi");
    const sys = requests[0].messages[0];
    expect(sys.role).toBe("system");
    expect(sys.content).toContain("----- AGENTS.md -----\nNever add dependencies.");
    expect(sys.content).toContain("----- QWEN.md -----\nSmall steps only.");
    expect(kinds(c.items)).toEqual(["user", "note", "assistant"]);
  });

  it("works without them, and skips one that leads outside the project", async () => {
    const { host } = fakeHost({ "/elsewhere/AGENTS.md": "secret" }, { links: { "/proj/AGENTS.md": "/elsewhere/AGENTS.md" } });
    const { chat, requests } = script(say("OK"));
    const c = new Conversation(chat, () => host, settings());
    await c.send("hi");
    expect(requests[0].messages[0].content).not.toContain("secret");
    expect(kinds(c.items)).toEqual(["user", "assistant"]);
  });

  it("always asks before changing them", () => {
    const all = { approve: "all" as const, askFor: "", skipFor: "**" };
    expect(skipsApproval("AGENTS.md", false, all, true)).toBe(false);
    expect(skipsApproval("QWEN.md", false, all, true)).toBe(false);
    expect(skipsApproval("docs/AGENTS.md", false, all, true)).toBe(true);
  });
});

describe("Claude's review", () => {
  const change = { rel: "src/a.ts", path: "/proj/src/a.ts", before: "x\n", after: "y\n", diff: [{ kind: "del" as const, text: "x" }, { kind: "add" as const, text: "y" }], added: 1, removed: 1 };

  it("asks with the task, what the model said, and the diff", () => {
    const items: Item[] = [
      { id: 1, kind: "user", text: "old task" },
      { id: 2, kind: "user", text: "Rename x to y" },
      { id: 3, kind: "assistant", text: "Reading a.ts first.", thinking: "", streaming: false },
      { id: 4, kind: "tool", name: "edit_file", label: "Edit src/a.ts", status: "waiting", change },
    ];
    const { task, reasoning } = reviewContext(items, 4);
    expect(task).toBe("Rename x to y");
    expect(reasoning).toBe("Reading a.ts first.");
    const p = reviewPrompt(change, task, reasoning);
    expect(p).toContain("> Rename x to y");
    expect(p).toContain("an edit to src/a.ts (+1 −1)");
    expect(p).toContain("- x\n+ y");
    expect(p).toContain("VERDICT: OK");
  });

  it("reads the verdict and the problems, also from bold Markdown", () => {
    expect(parseReview("VERDICT: OK\nLooks fine.")).toEqual({ verdict: "ok", problems: [] });
    const r = parseReview("**VERDICT: PROBLEMS**\n- `rangeRef` isn't exported from claude/context\n- uses Preact\nFIX: import from prompts.ts");
    expect(r.verdict).toBe("problems");
    expect(r.problems).toEqual(["`rangeRef` isn't exported from claude/context", "uses Preact"]);
    expect(parseReview("Let me read the file first").verdict).toBe("unclear");
    expect(reviewFix("VERDICT: PROBLEMS\n- a\nFIX: import from prompts.ts")).toBe("import from prompts.ts");
  });

  it("passes Claude's notes to the model when you reject with them", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat, requests } = script(call("edit_file", { path: "a.py", old_text: "x = 1", new_text: "x = 2" }), say("Fixed."));
    const c = new Conversation(chat, () => host, settings());
    const sending = c.send("change it");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    const tool = c.items.find((i) => i.kind === "tool")!;
    const review: Review = { status: "done", text: "VERDICT: PROBLEMS\n- x must stay 1\nFIX: leave it", verdict: "problems", problems: ["x must stay 1"] };
    c.setReview(tool.id, review);
    expect((c.items.find((i) => i.id === tool.id) as Extract<Item, { kind: "tool" }>).review?.verdict).toBe("problems");
    c.answer(tool.id, false, false, rejectionNotes(review));
    await sending;
    const sent = requests[1].messages[requests[1].messages.length - 1];
    expect(sent.role).toBe("tool");
    expect(sent.content).toContain("rejected");
    expect(sent.content).toContain("- x must stay 1");
    expect(sent.content).toContain("Suggested fix: leave it");
  });
});

describe("going in circles", () => {
  const summary = (n: number) =>
    `Summary: I have successfully implemented the first part of Phase 2, adding the Send to Local AI command to the Claude module. ` +
    `Files changed: src/modules/claude/index.tsx with the new command and import statements. It follows existing patterns, uses registerCommand, ` +
    `and is ready to be extended with content extraction when the Claude session API allows it. Verification: the code compiles (${n}).`;
  const writeDoc = (n: number): ChatChunk[] => [
    { message: { content: summary(n), tool_calls: [{ function: { name: "write_file", arguments: { path: "docs/notes.md", content: `v${n}` } } }] } },
    { done: true },
  ];

  it("pauses when the model repeats the same reply", async () => {
    const { host } = fakeHost({});
    const { chat, requests } = script(writeDoc(1), writeDoc(2), writeDoc(3), say("never"));
    const c = new Conversation(chat, () => host, settings(true));
    await c.send("go");
    expect(requests.length).toBe(2);
    expect(last(c.items)).toMatchObject({ kind: "note", text: expect.stringContaining("repeated its previous reply") });
    // The unrun call is still answered in the model's history.
    expect(c.messages[c.messages.length - 1]).toMatchObject({ role: "tool", content: expect.stringContaining("Not run") });
  });

  it("pauses on the 4th write to the same file in one message", async () => {
    const { host } = fakeHost({});
    const write = (n: number): ChatChunk[] => [{ message: { content: `Version ${n}.`, tool_calls: [{ function: { name: "write_file", arguments: { path: "a.md", content: `v${n}` } } }] } }, { done: true }];
    const { chat } = script(write(1), write(2), write(3), write(4), say("never"));
    const c = new Conversation(chat, () => host, settings(true));
    await c.send("go");
    expect(c.items.filter((i) => i.kind === "tool").length).toBe(3);
    expect(last(c.items)).toMatchObject({ kind: "note", text: expect.stringContaining("a 4th time") });
  });

  it("tells similar replies from different ones", () => {
    expect(similarText(summary(1), summary(2))).toBe(true);
    expect(similarText("Reading a.ts.", "Reading a.ts.")).toBe(false);
    expect(similarText(summary(1), "Now I'll add the import to panel.tsx, then wire the button to the command and check that the toast wording matches the other Claude commands in index.tsx and the settings schema descriptions.")).toBe(false);
  });
});

describe("handing an answer to Claude", () => {
  const change = (rel: string) => ({ rel, path: `/proj/${rel}`, before: "", after: "", diff: [], added: 1, removed: 0 });
  const items: Item[] = [
    { id: 1, kind: "user", text: "earlier" },
    { id: 2, kind: "assistant", text: "Earlier answer.", thinking: "", streaming: false },
    { id: 3, kind: "user", text: "Add a cart total" },
    { id: 4, kind: "tool", name: "read_file", label: "Read shop.py", status: "done", args: { path: "shop.py" } },
    { id: 5, kind: "tool", name: "edit_file", label: "Edit shop.py", status: "done", change: change("shop.py") },
    { id: 6, kind: "tool", name: "write_file", label: "Write test_shop.py", status: "rejected", change: change("test_shop.py") },
    { id: 7, kind: "tool", name: "read_file", label: "Read cart.py", status: "done", args: { path: "cart.py" } },
    { id: 8, kind: "assistant", text: "I added order_total.\nIt can't handle discounts yet.", thinking: "", streaming: false },
  ];

  it("gives Claude the task, the answer and the files, and leaves the ask to you", () => {
    const p = handoffPrompt(items)!;
    expect(p).toContain("> Add a cart total");
    expect(p).toContain("> I added order_total.\n> It can't handle discounts yet.");
    expect(p).toContain("Files it changed (already applied): @shop.py");
    expect(p).toContain("Changes I rejected: test_shop.py");
    expect(p).toContain("Files it read: cart.py"); // shop.py is listed as changed instead
    expect(p.endsWith("What I need from you: ")).toBe(true);
  });

  it("picks a given answer, with only that turn's files", () => {
    const p = handoffPrompt(items, 2)!;
    expect(p).toContain("> earlier");
    expect(p).not.toContain("shop.py");
  });

  it("has nothing to hand over before an answer", () => {
    expect(handoffPrompt([{ id: 1, kind: "user", text: "hi" }])).toBeNull();
    expect(handoffPrompt(items, 4)).toBeNull(); // a tool row isn't an answer
  });
});

describe("steering while it works", () => {
  it("hands a message over between two steps, and the model sees it before its next reply", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat, requests } = script(call("read_file", { path: "a.py" }), say("Changed course."), say("never"));
    const c = new Conversation(chat, () => host, settings());
    const sending = c.send("look at a.py");
    c.enqueue("Actually, only explain it", { atNextStep: true });
    await sending;
    expect(requests.length).toBe(2); // one answer, steered: not a second message afterwards
    const roles = requests[1].messages.map((m) => `${m.role}:${m.role === "user" ? m.content : ""}`);
    expect(roles.slice(-3)).toEqual(["assistant:", "tool:", "user:Actually, only explain it"]);
    expect(c.items.find((i) => i.kind === "user" && i.midway)).toMatchObject({ text: "Actually, only explain it" });
    expect(c.queued).toEqual([]);
  });

  it("keeps 'after' messages (editor actions, hand-offs) for a new message once the answer is done", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat, requests } = script(call("read_file", { path: "a.py" }), say("Done."), say("Second task done."));
    const c = new Conversation(chat, () => host, settings());
    const sending = c.send("first task");
    c.enqueue("second task");
    await sending;
    await until(() => requests.length === 3 && !c.busy);
    expect(c.items.filter((i) => i.kind === "user").map((i) => [(i as { text: string }).text, !!(i as { midway?: boolean }).midway])).toEqual([
      ["first task", false],
      ["second task", false],
    ]);
  });

  it("with no step left (a plain answer), the message goes as the next one", async () => {
    const { chat, requests } = script(say("Plain answer."), say("Reply to the follow-up."));
    const c = new Conversation(chat, () => null, settings());
    const sending = c.send("hi");
    c.enqueue("follow-up", { atNextStep: true });
    await sending;
    await until(() => requests.length === 2 && !c.busy);
    expect(requests[1].messages[requests[1].messages.length - 1]).toMatchObject({ role: "user", content: "follow-up" });
  });

  it("restores old saved queues of plain strings", () => {
    const c = new Conversation(script().chat, () => null, settings());
    expect(c.restore({ version: 1, items: [], messages: [], queued: ["old one"], toolsOff: false })).toBe(true);
    expect(c.queued).toEqual([{ text: "old one", atNextStep: false }]);
  });
});

describe("your instructions for every project", () => {
  it("come first, then the project's", async () => {
    const { host } = fakeHost({ "/proj/QWEN.md": "Project rule." });
    host.globalRules = async () => "My rule for everything.";
    const { chat, requests } = script(say("OK"));
    const c = new Conversation(chat, () => host, settings());
    await c.send("hi");
    const sys = String(requests[0].messages[0].content);
    expect(sys.indexOf("My rule for everything.")).toBeGreaterThan(0);
    expect(sys.indexOf("My rule for everything.")).toBeLessThan(sys.indexOf("Project rule."));
    expect(c.items.find((i) => i.kind === "note")).toMatchObject({ text: "Following your instructions (~/.perihelion/QWEN.md), QWEN.md." });
  });

  it("are skipped quietly when the file isn't there or can't be read", async () => {
    const { host } = fakeHost({});
    host.globalRules = async () => {
      throw new Error("nope");
    };
    const { chat } = script(say("OK"));
    const c = new Conversation(chat, () => host, settings());
    await c.send("hi");
    expect(kinds(c.items)).toEqual(["user", "assistant"]);
  });

  it("ship with a template that's about working well, not about Perihelion", () => {
    expect(TEMPLATE).toContain("wait for me to say go");
    expect(TEMPLATE).not.toMatch(/src\/modules|Tauri|React/);
  });
});

describe("pair mode", () => {
  const ok: Review = { status: "done", text: "VERDICT: OK", verdict: "ok", problems: [] };
  const bad = (p: string): Review => ({ status: "done", text: `VERDICT: PROBLEMS\n- ${p}`, verdict: "problems", problems: [p] });
  const edit = (to: string): ChatChunk[] => [{ message: { content: "", tool_calls: [{ function: { name: "edit_file", arguments: { path: "a.py", old_text: "x = 1", new_text: to } } }] } }, { done: true }];

  it("sends a flawed change back to the model with Claude's notes, then shows you the fixed one", async () => {
    const { host, files } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat, requests } = script(edit("x = 'two'"), edit("x = 2"), say("Done."));
    const c = new Conversation(chat, () => host, settings());
    c.pair = true;
    const verdicts = [bad("x must stay a number"), ok];
    c.reviewer = async () => verdicts.shift()!;
    const sending = c.send("make x two");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    // The first try never reached you; the model got Claude's notes.
    const tools = c.items.filter((i): i is Extract<Item, { kind: "tool" }> => i.kind === "tool");
    expect(tools.map((t) => t.status)).toEqual(["rejected", "waiting"]);
    expect(tools[0].result).toBe("Claude sent it back");
    expect(requests[1].messages[requests[1].messages.length - 1].content).toContain("- x must stay a number");
    c.answer(tools[1].id, true);
    await sending;
    expect(files["/proj/a.py"]).toBe("x = 2\n");
    expect(c.usage.turn.reviews).toBe(2);
  });

  it("after two send-backs for a file, you decide (never auto-applied)", async () => {
    const { host, files } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat } = script(edit("x = 'a'"), edit("x = 'b'"), edit("x = 'c'"), say("Done."));
    const c = new Conversation(chat, () => host, settings(true)); // auto-approve is on
    c.pair = true;
    c.reviewer = async () => bad("still a string");
    const sending = c.send("make x two");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    const tools = c.items.filter((i): i is Extract<Item, { kind: "tool" }> => i.kind === "tool");
    expect(tools.map((t) => t.status)).toEqual(["rejected", "rejected", "waiting"]);
    expect(tools[2].review?.verdict).toBe("problems");
    expect(files["/proj/a.py"]).toBe("x = 1\n");
    c.answer(tools[2].id, false);
    await sending;
  });

  it("an OK from Claude still leaves the decision to your approval settings", async () => {
    const { host, files } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat } = script(edit("x = 2"), say("Done."));
    const c = new Conversation(chat, () => host, settings(true));
    c.pair = true;
    c.reviewer = async () => ok;
    await c.send("make x two");
    expect(files["/proj/a.py"]).toBe("x = 2\n"); // auto-approve on: applied after Claude's OK
  });

  it("you can stop waiting for Claude, and Stop ends it", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat } = script(edit("x = 2"), say("Done."));
    const c = new Conversation(chat, () => host, settings());
    c.pair = true;
    c.reviewer = () => new Promise(() => {}); // Claude never answers
    const sending = c.send("make x two");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "reviewing"));
    const t = c.items.find((i) => i.kind === "tool")!;
    c.answer(t.id, true); // "Don't wait for Claude"
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    c.stop();
    await sending;
    expect(c.busy).toBe(false);
  });

  it("is off by default, and saved with the conversation", () => {
    const c = new Conversation(script().chat, () => null, settings());
    expect(c.pair).toBe(false);
    c.setPair(true);
    const d = new Conversation(script().chat, () => null, settings());
    expect(d.restore(JSON.parse(JSON.stringify(c.snapshot())))).toBe(true);
    expect(d.pair).toBe(true);
  });
});

describe("check after changes", () => {
  it("picks a command from what's at the project's top level", () => {
    expect(chooseCheck("", ["package.json", "tsconfig.json"], '{"scripts":{"typecheck":"tsc -b"}}')).toBe("npm run --silent typecheck");
    expect(chooseCheck("", ["package.json", "tsconfig.json"], '{"scripts":{"build":"vite"}}')).toBe("npx --no-install tsc --noEmit");
    expect(chooseCheck("", ["Cargo.toml"], null)).toBe("cargo check --quiet --message-format=short");
    expect(chooseCheck("", ["go.mod", "main.go"], null)).toBe("go vet ./...");
    expect(chooseCheck("", ["app.py"], null)).toContain("ruff check");
    expect(chooseCheck("", ["README.md"], null)).toBeNull();
    expect(chooseCheck("off", ["tsconfig.json"], null)).toBeNull();
    expect(chooseCheck("make check", ["tsconfig.json"], null)).toBe("make check");
  });

  it("keeps only the errors in files the model changed", () => {
    const out = [
      "src/a.ts(3,5): error TS2304: Cannot find name 'foo'.",
      "src/other.ts(1,1): error TS1005: ';' expected.",
      "./main.go:4:2: undefined: bar",
      "lib/a.ts(2,2): error TS1 something", // a different a.ts
      "src\\win.ts(1,1): error TS2 windows path",
    ].join("\n");
    expect(relevantLines(out, ["src/a.ts", "main.go", "src/win.ts"])).toEqual([
      "src/a.ts(3,5): error TS2304: Cannot find name 'foo'.",
      "./main.go:4:2: undefined: bar",
      "src\\win.ts(1,1): error TS2 windows path",
    ]);
  });

  it("reads a run: passed, failed in its files, failed elsewhere, can't run, too slow", () => {
    const run = (code: number | null, output = "", timedOut = false) => ({ code, output, timedOut, ms: 1200 });
    expect(outcome("c", run(0), ["a.ts"]).status).toBe("passed");
    expect(outcome("c", run(2, "a.ts(1,1): error"), ["a.ts"])).toMatchObject({ status: "failed", relevant: ["a.ts(1,1): error"] });
    expect(outcome("c", run(2, "b.ts(1,1): error"), ["a.ts"])).toMatchObject({ status: "failed", relevant: [], note: expect.stringContaining("probably there before") });
    expect(outcome("c", run(127, "sh: ruff: command not found"), ["a.py"]).status).toBe("error");
    expect(outcome("c", run(null, "", true), ["a.ts"]).status).toBe("error");
  });

  const fail = (lines: string[]): CheckOutcome => ({ command: "tsc", status: "failed", output: lines.join("\n"), relevant: lines, ms: 900 });
  const pass: CheckOutcome = { command: "tsc", status: "passed", output: "", relevant: [], ms: 900 };
  const edit = (to: string): ChatChunk[] => [{ message: { content: "", tool_calls: [{ function: { name: "edit_file", arguments: { path: "a.py", old_text: "x = 1", new_text: to } } }] } }, { done: true }];
  const fix: ChatChunk[] = [{ message: { content: "", tool_calls: [{ function: { name: "edit_file", arguments: { path: "a.py", old_text: "x = y", new_text: "x = 2" } } }] } }, { done: true }];

  it("sends errors in its files back, then stops when the check passes", async () => {
    const { host, files } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const { chat, requests } = script(edit("x = y"), say("Done."), fix, say("Fixed."));
    const c = new Conversation(chat, () => host, settings(true));
    const results = [fail(["a.py:1:5: F821 undefined name 'y'"]), pass];
    const seen: string[][] = [];
    c.checker = async (changed) => (seen.push(changed), results.shift()!);
    await c.send("set x");
    expect(files["/proj/a.py"]).toBe("x = 2\n");
    expect(seen).toEqual([["a.py"], ["a.py"]]);
    const checks = c.items.filter((i): i is Extract<Item, { kind: "check" }> => i.kind === "check");
    expect(checks.map((k) => [k.status, !!k.sentBack])).toEqual([["failed", true], ["passed", false]]);
    // The model saw the error, as the user's next message.
    expect(requests[2].messages[requests[2].messages.length - 1]).toMatchObject({ role: "user", content: expect.stringContaining("F821 undefined name 'y'") });
    expect(c.items[c.items.length - 1]).toMatchObject({ kind: "check", status: "passed" });
  });

  it("doesn't check when nothing changed, and leaves old errors elsewhere alone", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    let calls = 0;
    const { chat, requests } = script(say("Just an answer."));
    const c = new Conversation(chat, () => host, settings());
    c.checker = async () => (calls++, pass);
    await c.send("explain");
    expect(calls).toBe(0);

    const { chat: chat2, requests: r2 } = script(edit("x = 2"), say("Done."), say("never"));
    const d = new Conversation(chat2, () => host, settings(true));
    d.checker = async () => ({ command: "tsc", status: "failed", output: "b.py:1:1: E999", relevant: [], ms: 5, note: "elsewhere" });
    await d.send("set x");
    expect(r2.length).toBe(2); // not sent back
    expect(requests.length).toBe(1);
  });

  it("gives up after a few rounds and leaves it to you", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const again = (n: number): ChatChunk[] => [{ message: { content: "", tool_calls: [{ function: { name: "write_file", arguments: { path: "a.py", content: `x = y${n}\n` } } }] } }, { done: true }];
    const { chat } = script(again(0), say("Done."), again(1), say("Done."), again(2), say("Done."), again(3), say("Done."), say("never"));
    const c = new Conversation(chat, () => host, settings(true));
    c.checker = async () => fail(["a.py:1:5: F821 undefined name"]);
    await c.send("set x");
    const checks = c.items.filter((i): i is Extract<Item, { kind: "check" }> => i.kind === "check");
    expect(checks.length).toBe(4);
    expect(checks[3]).toMatchObject({ sentBack: false, note: expect.stringContaining("over to you") });
  });

  it("treats build files as always-ask, since they decide what the check runs", () => {
    const all = { approve: "all" as const, askFor: "", skipFor: "**" };
    for (const f of ["package.json", "web/package.json", "tsconfig.json", "tsconfig.node.json", "Cargo.toml", "src/build.rs", "go.mod", "pyproject.toml", "Makefile", ".cargo/config.toml"]) {
      expect(skipsApproval(f, false, all, true)).toBe(false);
    }
    expect(skipsApproval("src/app.ts", false, all, true)).toBe(true);
  });
});

describe("check rows", () => {
  it("show the program's name, not its whole path", () => {
    expect(shortCommand("/Users/me/.perihelion/extensions/x/bin/ruff check --select=F82 .")).toBe("ruff check --select=F82 .");
    expect(shortCommand('"C:/Users/Me Too/ruff.exe" check .')).toBe("ruff.exe check .");
    expect(shortCommand("npx --no-install tsc --noEmit")).toBe("npx --no-install tsc --noEmit");
  });
});

describe("what's open in the editor", () => {
  const snap: EditorSnapshot = {
    rel: "src/shop.py",
    language: "python",
    cursorLine: 12,
    lineCount: 40,
    problems: [
      { line: 30, severity: "warning", message: "unused import", source: "Ruff" },
      { line: 4, severity: "error", message: "Undefined name `rate`", source: "Ruff" },
    ],
  };

  it("describes the file, the cursor and the problems, errors first", () => {
    const c = editorContext(snap);
    expect(c.label).toBe("src/shop.py:12");
    expect(c.text).toContain("File: src/shop.py, cursor on line 12 of 40");
    expect(c.text.indexOf("Undefined name")).toBeLessThan(c.text.indexOf("unused import"));
  });

  it("includes a selection, cut short when it's long", () => {
    const c = editorContext({ ...snap, selection: { fromLine: 3, toLine: 8, text: "x = 1\ny = 2" } });
    expect(c.label).toBe("src/shop.py:3–8");
    expect(c.text).toContain("```python\nx = 1\ny = 2\n```");
    const long = editorContext({ ...snap, selection: { fromLine: 1, toLine: 500, text: Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n") } });
    expect(long.text).toContain("the selection goes on");
    expect(long.text).not.toContain("line 200");
  });

  it("goes to the model after your message, and shows as a label in the transcript", async () => {
    const { chat, requests } = script(say("It's undefined."));
    const c = new Conversation(chat, () => null, settings());
    await c.send("why is this red?", editorContext(snap));
    const sent = String(requests[0].messages[requests[0].messages.length - 1].content);
    expect(sent.startsWith("why is this red?\n\n---\n(Perihelion: what I have open")).toBe(true);
    expect(c.items[0]).toMatchObject({ kind: "user", text: "why is this red?", context: "src/shop.py:12" });
  });
});

describe("the same-file guard", () => {
  it("doesn't count a failed edit (text not found) as one of the writes", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const ed = (o: string, n: string): ChatChunk[] => [{ message: { content: "", tool_calls: [{ function: { name: "edit_file", arguments: { path: "a.py", old_text: o, new_text: n } } }] } }, { done: true }];
    const { chat } = script(ed("x = 1", "x = 2"), ed("nope", "y"), ed("x = 2", "x = 3"), ed("x = 3", "x = 4"), say("Done."));
    const c = new Conversation(chat, () => host, settings(true));
    await c.send("go");
    expect(c.items.filter((i) => i.kind === "note")).toEqual([]);
    expect(c.items[c.items.length - 1]).toMatchObject({ kind: "assistant", text: "Done." });
  });
});

describe("run_tests", () => {
  const runTests: ChatChunk[] = [{ message: { content: "", tool_calls: [{ function: { name: "run_tests", arguments: {} } }] } }, { done: true }];
  const tester = (code: number, output = "1 failed: test_total") => {
    const runs: string[] = [];
    return { runs, t: { command: async () => "npm test --silent", run: async (c: string) => (runs.push(c), { code, output, timedOut: false, ms: 2000 }) } };
  };

  it("is only offered when Perihelion knows the test command, and says so in the instructions", async () => {
    const { host } = fakeHost({});
    const { chat, requests } = script(say("ok"), say("ok"));
    const c = new Conversation(chat, () => host, settings());
    await c.send("hi");
    expect((requests[0].tools as { function: { name: string } }[] | undefined)?.map((t) => t.function.name)).not.toContain("run_tests");
    const d = new Conversation(chat, () => host, settings());
    d.tester = tester(0).t;
    await d.send("hi");
    expect((requests[1].tools as { function: { name: string } }[] | undefined)?.map((t) => t.function.name)).toContain("run_tests");
    expect(String(requests[1].messages[0].content)).toContain("run_tests runs the project's tests");
  });

  it("asks first, runs the project's command, and gives the model the result", async () => {
    const { host } = fakeHost({});
    const { chat, requests } = script(runTests, say("One test fails."), runTests, say("Still fails."));
    const c = new Conversation(chat, () => host, settings(true)); // even with edits auto-approved
    const { runs, t } = tester(1);
    c.tester = t;
    const sending = c.send("are the tests ok?");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    expect(runs).toEqual([]); // nothing ran before you said yes
    const row = c.items.find((i) => i.kind === "tool")!;
    c.answer(row.id, true, true); // "Allow for this conversation"
    await sending;
    expect(runs).toEqual(["npm test --silent"]);
    expect(String(requests[1].messages[requests[1].messages.length - 1].content)).toMatch(/failed \(exit code 1\)[\s\S]*1 failed: test_total/);
    // Allowed for the conversation: the next run doesn't ask.
    await c.send("again");
    expect(runs.length).toBe(2);
    expect(c.allowEdits).toBe(false); // "allow" was about the tests, not edits
  });

  it("asks a thinking model not to think only when told to", async () => {
    const { host } = fakeHost({});
    const { chat, requests } = script(say("ok"));
    await new Conversation(chat, () => host, () => ({ ...settings()(), think: false })).send("hi");
    expect(requests[0].think).toBe(false);
    const { chat: chat2, requests: requests2 } = script(say("ok"));
    await new Conversation(chat2, () => host, settings()).send("hi");
    expect("think" in requests2[0]).toBe(false); // the model's own default
  });

  it("runs just the target when the model gives one", async () => {
    const { host } = fakeHost({});
    const call = (target: string): ChatChunk[] => [{ message: { content: "", tool_calls: [{ function: { name: "run_tests", arguments: { target } } }] } }, { done: true }];
    const { chat, requests } = script(call("src.tests.users.test_house_utils"), say("ok"), call("x; rm -rf ~"), say("ok"));
    const c = new Conversation(chat, () => host, settings(true));
    const { runs, t } = tester(0);
    c.tester = t;
    const sending = c.send("test it");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    c.answer(c.items.find((i) => i.kind === "tool")!.id, true, true);
    await sending;
    expect(runs).toEqual(["npm test --silent src.tests.users.test_house_utils"]);
    expect(c.items.find((i) => i.kind === "tool")).toMatchObject({ label: "Run the tests: src.tests.users.test_house_utils" });
    // Anything a shell would act on is refused, not run.
    await c.send("again");
    expect(runs.length).toBe(1);
    expect(String(requests[3].messages[requests[3].messages.length - 1].content)).toContain("target must be test files or module names");
  });

  it("won't re-run tests that passed when nothing has changed since", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const call = (target: string): ChatChunk[] => [{ message: { content: "", tool_calls: [{ function: { name: "run_tests", arguments: { target } } }] } }, { done: true }];
    const { chat, requests } = script(call("tests.test_a"), call("tests.test_a"), call("tests.test_b"), say("Done: the tests pass."));
    const c = new Conversation(chat, () => host, settings(true));
    const { runs, t } = tester(0, "OK");
    c.tester = t;
    c.testsAllowed = true;
    await c.send("test it");
    // The repeat isn't run; a different target is.
    expect(runs).toEqual(["npm test --silent tests.test_a", "npm test --silent tests.test_b"]);
    expect(String(requests[2].messages[requests[2].messages.length - 1].content)).toContain("already passed");
  });

  it("takes asking again, after being told they passed, as finished", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    // What qwen3-coder did: a summary with the same run_tests, again and again.
    const again = (said: string): ChatChunk[] => [{ message: { content: said, tool_calls: [{ function: { name: "run_tests", arguments: { target: "tests.test_a" } } }] } }, { done: true }];
    const { chat, requests } = script(again("Let me run the tests."), again("All 4 tests pass. Summary: added tests for a."), again("I've added the tests; here is what each checks."), again("Final check."));
    const c = new Conversation(chat, () => host, settings(true));
    const { runs, t } = tester(0, "OK");
    c.tester = t;
    c.testsAllowed = true;
    await c.send("test it");
    // Run once, told once, then finished: the fourth reply is never asked for.
    expect(runs).toEqual(["npm test --silent tests.test_a"]);
    expect(requests.length).toBe(3);
    expect(c.items.some((i) => i.kind === "note" && i.text.includes("taken as finished"))).toBe(true);
    expect(String(c.messages[c.messages.length - 1].content)).toContain("You're finished");
    expect(c.busy).toBe(false);
  });

  it("still asks it to check its work when it finishes that way after changing files", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const again = (said: string): ChatChunk[] => [{ message: { content: said, tool_calls: [{ function: { name: "run_tests", arguments: { target: "tests" } } }] } }, { done: true }];
    const { chat, requests } = script(call("edit_file", { path: "a.py", old_text: "x = 1", new_text: "x = 2" }), again("Now the tests."), again("They pass; I changed x to 2."), again("Summary of the change to a.py."), say("Checked: a.py does it."));
    const c = new Conversation(chat, () => host, settings(true, true));
    const { runs, t } = tester(0, "OK");
    c.tester = t;
    c.testsAllowed = true;
    await c.send("go");
    expect(runs).toEqual(["npm test --silent tests"]);
    expect(requests.length).toBe(5);
    expect(String(requests[4].messages[requests[4].messages.length - 1].content)).toBe(SELF_CHECK);
  });

  it("does re-run them after a change", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const run: ChatChunk[] = [{ message: { content: "", tool_calls: [{ function: { name: "run_tests", arguments: { target: "tests" } } }] } }, { done: true }];
    const { chat } = script(run, call("edit_file", { path: "a.py", old_text: "x = 1", new_text: "x = 2" }), run, say("Done"));
    const c = new Conversation(chat, () => host, settings(true));
    const { runs, t } = tester(0, "OK");
    c.tester = t;
    c.testsAllowed = true;
    await c.send("go");
    expect(runs).toHaveLength(2);
  });

  it("accepts test files and modules as targets, nothing else", () => {
    expect(testTarget(undefined)).toBe("");
    expect(testTarget("  ")).toBe("");
    expect(testTarget("tests/test_dates.py")).toBe("tests/test_dates.py");
    expect(testTarget("src.tests.users src.tests.kai.test_x")).toBe("src.tests.users src.tests.kai.test_x");
    expect(testTarget("src/a.test.ts:12")).toBe("src/a.test.ts:12");
    for (const bad of ["a; rm -rf ~", "a && b", "$(id)", "a|b", "--settings=evil", "../../etc", "a`b`", "a > out"]) expect(testTarget(bad)).toBeNull();
  });

  it("tells the model when you say no", async () => {
    const { host } = fakeHost({});
    const { chat, requests } = script(runTests, say("OK, skipping."));
    const c = new Conversation(chat, () => host, settings());
    const { runs, t } = tester(0);
    c.tester = t;
    const sending = c.send("check it");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    c.answer(c.items.find((i) => i.kind === "tool")!.id, false);
    await sending;
    expect(runs).toEqual([]);
    expect(String(requests[1].messages[requests[1].messages.length - 1].content)).toContain("didn't want the tests run");
  });

  it("picks the project's test command", () => {
    expect(chooseTests("", ["package.json"], '{"scripts":{"test":"vitest run"}}')).toBe("npm test --silent");
    expect(chooseTests("", ["package.json"], '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}')).toBeNull();
    expect(chooseTests("", ["Cargo.toml"], null)).toBe("cargo test --quiet");
    expect(chooseTests("", ["pyproject.toml"], null)).toBe("python3 -m pytest -q");
    expect(chooseTests("off", ["Cargo.toml"], null)).toBeNull();
    expect(testReport("t", { code: 0, output: "", timedOut: false, ms: 1500 })).toBe("`t` passed in 1.5 s.");
  });
});

describe("inline completions", () => {
  it("only ask at the end of a line (or before closing brackets)", () => {
    expect(shouldSuggest("    total = sum(", ")", "def f():\n    total = sum(")).toBe(true);
    expect(shouldSuggest("    retu", "", "def f():\n    retu")).toBe(true);
    expect(shouldSuggest("x = ", "foo(bar)", "x = ")).toBe(false); // code after the cursor
    expect(shouldSuggest("", "", "")).toBe(false); // empty file
    expect(shouldSuggest("", "", "def f():\n")).toBe(true); // a fresh line under code
  });

  it("clean up what the model wrote", () => {
    expect(trimSuggestion("prices)\n    return total", ")\n")).toBe("prices)\n    return total");
    // It repeated the code after the cursor: cut there.
    expect(trimSuggestion("x + 1\n    return result\n", "\n    return result\n")).toBe("x + 1");
    expect(trimSuggestion("   \n  ", "")).toBe("");
    expect(trimSuggestion(Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n"), "").split("\n").length).toBe(8);
  });
});

describe("check after a pause", () => {
  it("still runs the check (without sending errors back) when the model gets paused", async () => {
    const { host } = fakeHost({ "/proj/a.py": "x = 1\n" });
    const w = (n: number): ChatChunk[] => [{ message: { content: `Version ${n}.`, tool_calls: [{ function: { name: "write_file", arguments: { path: "a.py", content: `x = ${n}\n` } } }] } }, { done: true }];
    const { chat, requests } = script(w(1), w(2), w(3), w(4), say("never"));
    const c = new Conversation(chat, () => host, settings(true));
    c.checker = async () => ({ command: "tsc", status: "failed", output: "a.py:1:1: E", relevant: ["a.py:1:1: E"], ms: 5 });
    await c.send("go");
    const check = c.items.find((i) => i.kind === "check");
    expect(check).toMatchObject({ status: "failed", sentBack: false, note: expect.stringContaining("paused") });
    expect(requests.length).toBe(4);
  });
});

describe("several conversations per folder", () => {
  const conv = (text: string): SavedConversation => ({ version: 1, savedAt: 5, items: [{ id: 1, kind: "user", text }], messages: [], queued: [], toolsOff: false, usage: { input: 0, output: 0, requests: 0, workMs: 0, since: 0, turn: { input: 0, output: 0, ms: 0 } } });

  it("reads the older one-conversation files as a history of one", () => {
    const s = parseStore(JSON.stringify(conv("Fix the cart")));
    expect(s.conversations.length).toBe(1);
    expect(s.conversations[0].title).toBe("Fix the cart");
    expect(s.current).toBe(s.conversations[0].id);
    expect(parseStore(null).conversations).toEqual([]);
    expect(parseStore("not json").conversations).toEqual([]);
  });

  it("keeps the newest first, replaces by id, and drops the oldest past the limit", () => {
    let s = emptyStore();
    s = upsert(s, { id: "a", title: "A", updatedAt: 1, data: conv("A") });
    s = upsert(s, { id: "b", title: "B", updatedAt: 2, data: conv("B") });
    s = upsert(s, { id: "a", title: "A2", updatedAt: 3, data: conv("A") });
    expect(s.conversations.map((c) => c.title)).toEqual(["A2", "B"]);
    expect(s.current).toBe("a");
    for (let i = 0; i < MAX_CONVERSATIONS + 5; i++) s = upsert(s, { id: `x${i}`, title: `${i}`, updatedAt: 10 + i, data: conv("x") });
    expect(s.conversations.length).toBe(MAX_CONVERSATIONS);
    expect(s.conversations.some((c) => c.id === "b")).toBe(false);
    expect(remove(s, s.current!).current).toBeNull();
  });

  it("titles a conversation by its first message, on one line", () => {
    expect(titleOf([{ id: 1, kind: "user", text: "Fix\nthe   cart total" }])).toBe("Fix the cart total");
    expect(titleOf([]).length).toBeGreaterThan(0);
    expect(titleOf([{ id: 1, kind: "user", text: "x".repeat(100) }]).length).toBe(60);
  });
});

describe("writes that are really attempts to run something", () => {
  it("refuses a file holding just a command, and an empty write meant to delete", () => {
    expect(runAttempt("tmp_check.ts", "npx tsc --noEmit", false)).toContain("doesn't run it");
    expect(runAttempt("check.py", "python3 -m pytest\n", false)).toContain("doesn't run it");
    expect(runAttempt("tmp_check.ts", "", true)).toContain("doesn't delete it");
    // Real files are fine: scripts, longer code, an empty new file.
    expect(runAttempt("scripts/test.sh", "npm test", false)).toBeNull();
    expect(runAttempt("Makefile", "make all", false)).toBeNull();
    expect(runAttempt("src/a.ts", "export const go = 1;\n", false)).toBeNull();
    expect(runAttempt("src/__init__.py", "", false)).toBeNull();
  });

  it("refuses 'try it' scripts, not real tests or new code", () => {
    // What qwen3-coder wrote in the benchmark's false-premise task.
    expect(runAttempt("debug-slugify.js", 'import { slugify } from "./text.js";\nconsole.log(slugify("Hello World"));\n', false)).toContain("can't run it");
    expect(runAttempt("test-slugify.mjs", 'import { slugify } from "./text.js";\nconsole.log(slugify("Hello World"));\n', false)).toContain("can't run it");
    expect(runAttempt("verify.py", "from dates import business_days\nprint(business_days(1, 2))\n", false)).toContain("can't run it");
    expect(runAttempt("check_dates.py", "from dates import business_days\nprint(business_days(1, 2))\n", false)).toContain("can't run it");
    // Real tests, normal new modules, and edits to an existing file go through.
    expect(runAttempt("test-slugify.mjs", 'import { test } from "node:test";\nimport assert from "node:assert";\ntest("x", () => assert.equal(1, 1));\n', false)).toBeNull();
    expect(runAttempt("tests/test_dates.py", "import unittest\nclass T(unittest.TestCase):\n    def test_a(self): print(1)\n", false)).toBeNull();
    expect(runAttempt("src/logger.ts", "export const log = (s: string) => console.log(s);\n", false)).toBeNull();
    expect(runAttempt("debug.ts", "console.log(1)\n", true)).toBeNull();
  });

  it("tells the model instead of writing it", async () => {
    const { host, files } = fakeHost({});
    const { chat, requests } = script(call("write_file", { path: "tmp_check.ts", content: "npx tsc --noEmit" }), say("OK, I'll stop."));
    const c = new Conversation(chat, () => host, settings(true));
    await c.send("check it");
    expect(files["/proj/tmp_check.ts"]).toBeUndefined();
    expect(String(requests[1].messages[requests[1].messages.length - 1].content)).toContain("doesn't run it");
  });
});

describe("search_code", () => {
  const find: ChatChunk[] = [{ message: { content: "", tool_calls: [{ function: { name: "search_code", arguments: { query: "where is tax added" } } }] } }, { done: true }];

  it("is offered only when search by meaning is on, and returns numbered code", async () => {
    const { host } = fakeHost({});
    const { chat, requests } = script(say("hi"), find, say("Found it in shop.py."));
    const c = new Conversation(chat, () => host, settings());
    await c.send("hello");
    expect((requests[0].tools as { function: { name: string } }[]).map((t) => t.function.name)).not.toContain("search_code");

    const d = new Conversation(chat, () => host, settings());
    const asked: string[] = [];
    d.finder = async (q) => (asked.push(q), [{ path: "shop.py", start: 12, end: 13, text: "subtotal = sum(prices)\nreturn subtotal * (1 + tax)" }]);
    await d.send("where is the tax?");
    expect((requests[1].tools as { function: { name: string } }[]).map((t) => t.function.name)).toContain("search_code");
    expect(String(requests[1].messages[0].content)).toContain("search_code finds code by what it does");
    expect(asked).toEqual(["where is tax added"]);
    const result = String(requests[2].messages[requests[2].messages.length - 1].content);
    expect(result).toBe("shop.py, lines 12-13:\n12| subtotal = sum(prices)\n13| return subtotal * (1 + tax)");
    expect(d.items.find((i) => i.kind === "tool")).toMatchObject({ label: "Find code: where is tax added", result: "1 place" });
  });

  it("passes on what's wrong (no model, old homebase) in words the model and you can act on", async () => {
    const { host } = fakeHost({});
    const { chat, requests } = script(find, say("ok"));
    const c = new Conversation(chat, () => host, settings());
    c.finder = async () => {
      throw new Error("The embedding model isn't in Ollama yet. On the machine running Ollama: ollama pull nomic-embed-text");
    };
    await c.send("where?");
    expect(String(requests[1].messages[requests[1].messages.length - 1].content)).toContain("ollama pull nomic-embed-text");
  });
});
