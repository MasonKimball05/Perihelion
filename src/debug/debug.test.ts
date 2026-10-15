import { describe, expect, it } from "vitest";
import { DapClient, DapError } from "./client";
import { ADAPTERS, debugTypeForFile, detectDebugConfigs, parseDebugConfigs } from "./config";
import { parseRunFile } from "../modules/run/config";

function fake() {
  const sent: Record<string, unknown>[] = [];
  const client = new DapClient((json) => void sent.push(JSON.parse(json)));
  return { sent, client };
}

describe("DAP client", () => {
  it("numbers requests and matches responses by request_seq", async () => {
    const { sent, client } = fake();
    const a = client.request("threads");
    const b = client.request("stackTrace", { threadId: 1 });
    expect(sent.map((m) => [m.seq, m.type, m.command])).toEqual([
      [1, "request", "threads"],
      [2, "request", "stackTrace"],
    ]);
    await client.handle(JSON.stringify({ seq: 9, type: "response", request_seq: 2, success: true, command: "stackTrace", body: { stackFrames: [] } }));
    await client.handle(JSON.stringify({ seq: 10, type: "response", request_seq: 1, success: true, command: "threads", body: { threads: [{ id: 1 }] } }));
    expect(await a).toEqual({ threads: [{ id: 1 }] });
    expect(await b).toEqual({ stackFrames: [] });
  });

  it("rejects failed requests with the adapter's message", async () => {
    const { client } = fake();
    const p = client.request("evaluate", { expression: "x +" });
    await client.handle(JSON.stringify({ seq: 3, type: "response", request_seq: 1, success: false, command: "evaluate", message: "SyntaxError" }));
    await expect(p).rejects.toBeInstanceOf(DapError);
    await expect(p).rejects.toThrow("SyntaxError");
  });

  it("routes events and unsubscribes", async () => {
    const { client } = fake();
    const got: unknown[] = [];
    const off = client.on("stopped", (b) => got.push(b));
    await client.handle(JSON.stringify({ seq: 4, type: "event", event: "stopped", body: { reason: "breakpoint", threadId: 1 } }));
    off();
    await client.handle(JSON.stringify({ seq: 5, type: "event", event: "stopped", body: { reason: "step" } }));
    expect(got).toEqual([{ reason: "breakpoint", threadId: 1 }]);
  });

  it("answers reverse requests, and refuses unknown ones", async () => {
    const { sent, client } = fake();
    client.onRequest<{ args: string[] }>("runInTerminal", (a) => ({ shellProcessId: a.args.length }));
    await client.handle(JSON.stringify({ seq: 7, type: "request", command: "runInTerminal", arguments: { args: ["python", "x.py"], cwd: "/p" } }));
    await client.handle(JSON.stringify({ seq: 8, type: "request", command: "startDebugging", arguments: {} }));
    expect(sent[0]).toMatchObject({ type: "response", request_seq: 7, success: true, command: "runInTerminal", body: { shellProcessId: 2 } });
    expect(sent[1]).toMatchObject({ type: "response", request_seq: 8, success: false, command: "startDebugging" });
  });

  it("fails pending requests when the adapter goes away, and ignores garbage", async () => {
    const { client } = fake();
    const p = client.request("continue");
    await client.handle("not json");
    client.dispose("adapter crashed");
    await expect(p).rejects.toThrow("adapter crashed");
  });
});

describe("debug configurations", () => {
  const runJson = `{
    // both kinds live together
    "configurations": [
      { "name": "Server", "command": "python manage.py runserver" },
      { "name": "Debug server", "type": "python", "program": "manage.py", "args": ["runserver", "--noreload"], "django": true },
      { "name": "Debug API", "type": "go", "program": "./cmd/api" },
      { "name": "Not a debugger", "type": "ruby" }
    ]
  }`;

  it("run.json holds both: run entries for ⌘R, typed entries for the debugger", () => {
    // "Not a debugger" has a type but no command: neither list takes it.
    expect(parseRunFile(runJson).map((c) => c.name)).toEqual(["Server"]);
    expect(parseDebugConfigs(runJson).map((c) => [c.name, c.type])).toEqual([
      ["Debug server", "python"],
      ["Debug API", "go"],
    ]);
  });

  it("detects Django and Go projects and the current file", () => {
    const names = (n: string[]) => new Set(n);
    expect(detectDebugConfigs(names(["manage.py"]), "/p/app/views.py").map((c) => c.name)).toEqual([
      "Debug current file",
      "Debug Django runserver",
      "Debug Django tests",
      "Attach to Python (debugpy on port 5678)",
    ]);
    expect(detectDebugConfigs(names(["manage.py"]), null)[0].args).toEqual(["runserver", "--noreload"]);
    expect(detectDebugConfigs(names(["go.mod"]), "/p/README.md").map((c) => c.name)).toEqual(["Debug go run .", "Attach to a Go process…"]);
    expect(debugTypeForFile("/a/b.GO")).toBe("go");
    expect(debugTypeForFile(null)).toBeNull();
  });

  it("builds launch requests with absolute paths and the project's python", () => {
    const tools = { python: "/p/.venv/bin/python" };
    const py = ADAPTERS.python.launch({ name: "x", type: "python", program: "manage.py", args: ["runserver"], django: true }, "/p", null, tools);
    expect(py).toMatchObject({ request: "launch", program: "/p/manage.py", args: ["runserver"], cwd: "/p", python: "/p/.venv/bin/python", django: true, console: "integratedTerminal", justMyCode: true });
    const cur = ADAPTERS.python.launch({ name: "f", type: "python" }, "/p", "/p/a b.py", tools);
    expect(cur.program).toBe("/p/a b.py");
    const go = ADAPTERS.go.launch({ name: "g", type: "go", program: "./cmd/api" }, "/p", null, tools);
    expect(go).toMatchObject({ mode: "debug", program: "/p/cmd/api" });
    expect(ADAPTERS.python.command(tools)).toEqual({ command: "/p/.venv/bin/python", args: ["-m", "debugpy.adapter"], tcp: false });
    expect(ADAPTERS.go.command(tools).tcp).toBe(true);
  });

  it("recognises a missing adapter so it can offer to install it", () => {
    expect(ADAPTERS.python.missing("/p/.venv/bin/python: No module named debugpy.adapter")).toBe(true);
    expect(ADAPTERS.go.missing("couldn't start `dlv`: No such file or directory")).toBe(true);
    expect(ADAPTERS.python.installHint({ python: "/p/.venv/bin/python" })).toBe("/p/.venv/bin/python -m pip install debugpy");
  });
});

import { hoverExpression } from "./hoverExpr";

describe("hover expression", () => {
  const at = (line: string, word: string, offset = 0) => hoverExpression(line, line.indexOf(word) + offset)?.expr ?? null;
  it("takes the dotted chain up to the hovered name", () => {
    const l = "    total = self.order.total + tax";
    expect(at(l, "total")).toBe("total");
    expect(at(l, "self")).toBe("self");
    expect(at(l, "order", 2)).toBe("self.order");
    expect(at(l, "total +", 1)).toBe("self.order.total");
    expect(at(l, "tax")).toBe("tax");
  });
  it("leaves keywords, strings and comments alone", () => {
    expect(at("    return value", "return")).toBeNull();
    expect(at('print("hello world")', "world")).toBeNull();
    expect(at("x = 1  # count things", "count")).toBeNull();
    expect(at("print(x)", "x")).toBe("x");
  });
});

import { parseBreakpoints } from "./breakpoints";
import { parseSession, serializeSession } from "../sessionData";

describe("breakpoints in the session file", () => {
  it("keeps good entries and drops malformed ones", () => {
    const m = parseBreakpoints({
      "/ws/a.py": [{ line: 3, enabled: true, condition: "x > 1" }, { line: 0 }, { line: "4" }, { line: 7, enabled: false, logMessage: "x={x}", verified: true }],
      "relative.py": [{ line: 1 }],
      "/ws/b.py": "nope",
    });
    expect([...m.keys()]).toEqual(["/ws/a.py"]);
    expect(m.get("/ws/a.py")).toEqual([
      { line: 3, enabled: true, condition: "x > 1" },
      { line: 7, enabled: false, logMessage: "x={x}" },
    ]);
    expect(parseBreakpoints(null).size).toBe(0);
  });

  it("round-trips module parts through the session format", () => {
    const s = { tabs: [], groups: [], activeGroup: "", sidebar: "debug", sidebarVisible: true, panel: "terminal", panelVisible: false, layout: { sidebarWidth: 260, panelHeight: 260 } };
    const parts = { "debug.breakpoints": { "/ws/a.py": [{ line: 2, enabled: true }] }, "debug.watches": ["total"] };
    const d = serializeSession(s as never, "/ws", () => undefined, [], 0, parts);
    expect(parseSession(JSON.stringify(d), "/ws")?.parts).toEqual(parts);
    // Older session files have no parts.
    expect(parseSession(JSON.stringify({ ...d, parts: undefined }), "/ws")?.parts).toEqual({});
  });
});

describe("attach configurations", () => {
  it("reads attach entries and builds the attach request", () => {
    const [a, b] = parseDebugConfigs(`[
      { "name": "Attach", "type": "python", "request": "attach", "port": 5679 },
      { "name": "Odd", "type": "python", "request": "teleport" },
      { "name": "Go", "type": "go", "request": "attach", "processId": 42 }
    ]`);
    expect(a.request).toBe("attach");
    expect(b.name).toBe("Go");
    expect(ADAPTERS.python.attach(a, "/ws")).toMatchObject({ request: "attach", connect: { host: "127.0.0.1", port: 5679 }, pathMappings: [{ localRoot: "/ws", remoteRoot: "/ws" }] });
    expect(ADAPTERS.go.attach(b, "/ws")).toMatchObject({ request: "attach", mode: "local", processId: 42 });
  });

  it("offers attach entries next to the launch ones", () => {
    const names = detectDebugConfigs(new Set(["manage.py"]), "/ws/app.py").map((c) => c.name);
    expect(names).toContain("Attach to Python (debugpy on port 5678)");
    expect(detectDebugConfigs(new Set(["go.mod"]), null).map((c) => c.name)).toContain("Attach to a Go process…");
  });
});

import { debugFromRun, sameDebugTarget, splitCommand } from "./config";

describe("debugging run configurations", () => {
  it("splits simple commands and refuses shell plumbing", () => {
    expect(splitCommand(`\${python} manage.py runserver "0.0.0.0:8000" --settings='a b'`)).toEqual(["${python}", "manage.py", "runserver", "0.0.0.0:8000", "--settings=a b"]);
    expect(splitCommand("make build && ./run")).toBeNull();
    expect(splitCommand("echo $(date)")).toBeNull();
    expect(splitCommand('unterminated "quote')).toBeNull();
  });

  it("turns python and go run commands into debug configurations", () => {
    expect(debugFromRun({ name: "Server", command: "DJANGO_DEBUG=1 ${python} manage.py runserver 8001" })).toEqual({
      name: "Debug: Server",
      type: "python",
      program: "manage.py",
      args: ["runserver", "8001", "--noreload"],
      django: true,
      env: { DJANGO_DEBUG: "1" },
      cwd: undefined,
      source: "detected",
    });
    expect(debugFromRun({ name: "Tests", command: "python3 -u -m pytest -x tests" })).toMatchObject({ module: "pytest", args: ["-x", "tests"] });
    expect(debugFromRun({ name: "API", command: "go run ./cmd/api --port 9000" })).toMatchObject({ type: "go", program: "./cmd/api", args: ["--port", "9000"] });
    expect(debugFromRun({ name: "dev", command: "npm run dev" })).toMatchObject({ type: "node", runtimeExecutable: "npm", runtimeArgs: ["run", "dev"] });
    expect(debugFromRun({ name: "srv", command: "node --watch server.mjs 3000" })).toMatchObject({ type: "node", program: "server.mjs", args: ["3000"] });
    expect(debugFromRun({ name: "make", command: "make build" })).toBeNull();
    expect(debugFromRun({ name: "repl", command: "python3" })).toBeNull();
  });

  it("recognises two entries that debug the same thing", () => {
    const a = debugFromRun({ name: "x", command: "${python} manage.py runserver" })!;
    expect(sameDebugTarget(a, { name: "Debug Django runserver", type: "python", program: "manage.py", args: ["runserver", "--noreload"] })).toBe(true);
    expect(sameDebugTarget(a, { name: "y", type: "python", program: "manage.py", args: ["test"] })).toBe(false);
  });
});

import { pickCargoBinary } from "./config";

describe("Rust and C with LLDB", () => {
  it("debugs cargo run configurations and picks the right binary", () => {
    expect(debugFromRun({ name: "Server", command: "cargo run --bin server -- --port 8080" })).toMatchObject({ type: "lldb", cargo: "server", args: ["--port", "8080"] });
    expect(debugFromRun({ name: "App", command: "cargo run" })).toMatchObject({ type: "lldb", cargo: true, args: [] });
    expect(debugFromRun({ name: "Rel", command: "cargo run --release" })).toBeNull();
    const bins = [
      { name: "helper", kind: "example", path: "/t/examples/helper" },
      { name: "app", kind: "bin", path: "/t/app" },
    ];
    expect(pickCargoBinary(bins, true)?.path).toBe("/t/app");
    expect(pickCargoBinary(bins, "helper")?.path).toBe("/t/examples/helper");
    expect(pickCargoBinary(bins, "nope")).toBeNull();
    expect(detectDebugConfigs(new Set(["Cargo.toml"]), null).map((c) => c.name)).toEqual(["Debug cargo run", "Attach to a process with LLDB…"]);
    expect(ADAPTERS.lldb.launch({ name: "x", type: "lldb", program: "/t/app", env: { A: "1" } }, "/ws", null, { python: "" })).toMatchObject({ program: "/t/app", env: ["A=1"] });
    expect(parseDebugConfigs(`[{ "name": "C", "type": "lldb", "program": "./a.out" }]`)[0].type).toBe("lldb");
  });
});
