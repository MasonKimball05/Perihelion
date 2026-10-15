import { describe, expect, it } from "vitest";
import { Conversation, similarText, toolCallLimit, type ChatChunk, type ChatFn, type ChatRequest, type Item, type ToolHost } from "./agent";
import { applyEdit, fileFilter, globMatch, insideRoot, skipsApproval, lineDiff, numberLines, parseArgs, resolvePath, writeRule } from "./tools";
import { localPrompt } from "./prompts";
import { clock, tokens } from "./usage";
import { parseReview, rejectionNotes, reviewContext, reviewFix, reviewPrompt, type Review } from "./review";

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

const settings = (autoApproveEdits = false) => () => ({ model: "qwen3-coder:30b", contextLength: 0, approval: { approve: autoApproveEdits ? ("all" as const) : ("ask" as const), askFor: "", skipFor: "" } });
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

  it("never writes inside .git, and always asks about .loom even with auto-approve", async () => {
    const { host, files, written } = fakeHost({});
    const { chat, requests } = script(
      call("write_file", { path: ".git/hooks/pre-commit", content: "rm -rf ~" }),
      call("write_file", { path: ".loom/run.json", content: "[]" }),
      say("Done."),
    );
    const c = new Conversation(chat, () => host, settings(true));
    const sent = c.send("set things up");
    await until(() => c.items.some((i) => i.kind === "tool" && i.status === "waiting"));
    expect(last(requests[1].messages)?.content).toContain(".git");
    expect(written).toEqual([]); // auto-approve didn't apply to .loom
    c.answer(c.items.find((i) => i.kind === "tool" && i.status === "waiting")!.id, true);
    await sent;
    expect(Object.keys(files)).toEqual(["/proj/.loom/run.json"]);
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
    expect(c.queued).toEqual(["two", "three"]);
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
    expect(c.queued).toEqual(["b"]);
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
    expect(c.queued).toEqual(["two"]);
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
