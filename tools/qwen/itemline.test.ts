import { describe, expect, it } from "vitest";
import { itemLine } from "./host";
import type { Item } from "../../src/modules/local-ai/agent";

describe("itemLine", () => {
  it("shows the model's narration, not just [qwen]", () => {
    const a = { id: 1, kind: "assistant", text: "Let me check the\n  decorators first.", thinking: "", streaming: false } as Item;
    expect(itemLine(a)).toMatch(/\[qwen\] Let me check the decorators first\.$/);
  });
  it("includes thinking when present", () => {
    const a = { id: 2, kind: "assistant", text: "Editing now.", thinking: "The bug is an off-by-one.", streaming: false } as Item;
    expect(itemLine(a)).toMatch(/\[qwen\] \(thinking\) The bug is an off-by-one\. \/ Editing now\.$/);
  });
  it("falls back when the turn has no text", () => {
    const a = { id: 3, kind: "assistant", text: "", thinking: "", streaming: false } as Item;
    expect(itemLine(a)).toMatch(/\[qwen\] \(no text\)$/);
  });
  it("still labels tools", () => {
    const t = { id: 4, kind: "tool", label: "Read src/x.py" } as Item;
    expect(itemLine(t)).toMatch(/\[tool\] Read src\/x\.py$/);
  });
});

describe("runTask's log", () => {
  it("shows each turn once it has finished streaming, in order", async () => {
    const http = await import("node:http");
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { runTask } = await import("./host");
    // A fake Ollama: the first answer narrates, a few pieces at a time, then
    // reads a file; the second is the final reply.
    let asked = 0;
    const server = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        asked++;
        const chunks =
          asked === 1
            ? [{ message: { content: "I'll read " } }, { message: { content: "a.txt first, " } }, { message: { content: "because the task names it." } }, { message: { tool_calls: [{ function: { name: "read_file", arguments: { path: "a.txt" } } }] } }, { done: true }]
            : [{ message: { content: "It says hello. " } }, { message: { content: "Done." } }, { done: true }];
        res.writeHead(200, { "Content-Type": "application/x-ndjson" });
        for (const c of chunks) res.write(JSON.stringify(c) + "\n");
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "itemline-"));
    fs.writeFileSync(path.join(dir, "a.txt"), "hello\n");
    const lines: string[] = [];
    try {
      await runTask(dir, "What does a.txt say?", { host: `http://127.0.0.1:${port}`, model: "fake", check: "off", tests: "off", onItem: (i) => lines.push(itemLine(i).slice(9)) });
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const said = lines.filter((l) => !l.startsWith("[note]"));
    expect(said).toEqual([
      expect.stringMatching(/^\[user\] /),
      "[qwen] I'll read a.txt first, because the task names it.",
      "[tool] Read a.txt",
      "[qwen] It says hello. Done.",
    ]);
  });
});
