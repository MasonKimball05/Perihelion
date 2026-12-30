import { describe, expect, it } from "vitest";
import cargoOut from "./samples/cargo.out.txt?raw";
import goOut from "./samples/go.out.txt?raw";
import jestErr from "./samples/jest.err.txt?raw";
import jestOut from "./samples/jest.out.txt?raw";
import pytestOut from "./samples/pytest.out.txt?raw";
import unittestErr from "./samples/unittest.err.txt?raw";
import vitestErr from "./samples/vitest.err.txt?raw";
import vitestOut from "./samples/vitest.out.txt?raw";
import { afterPart, BROKEN, reader, resultsFor, worst, type TestResult } from "./parse";
import { debugConfigFor, pickCargoTest } from "./debugTest";
import { argsForName, argsForTest, findSuites, suiteFor, testsIn, type Kind, type Suite } from "./runners";

function read(kind: Kind, out: string, err = "", opts = {}) {
  const results = new Map<string, TestResult>();
  const r = reader(kind, results, opts);
  // The two streams arrive in any order: take turns.
  const o = out.split("\n");
  const e = err.split("\n");
  for (let i = 0; i < Math.max(o.length, e.length); i++) {
    if (i < e.length) r.line(e[i], "err");
    if (i < o.length) r.line(o[i], "out");
  }
  r.end();
  return results;
}
const short = (m: Map<string, TestResult>) => [...m.values()].map((r) => `${r.status} ${r.id}${r.at ? ` @${r.at.path}:${r.at.line}` : ""}`).sort();

describe("what test runners print", () => {
  it("Vitest", () => {
    const got = read("vitest", vitestOut, vitestErr);
    expect(short(got)).toEqual([
      "failed src/a.test.ts > math > breaks @src/a.test.ts:5",
      "failed src/a.test.ts > top @src/a.test.ts:9",
      "failed src/bad.test.ts @src/bad.test.ts:1",
      "passed src/a.test.ts > math > adds > things",
      "skipped src/a.test.ts > math > later",
    ]);
    expect(got.get("src/a.test.ts > math > breaks")?.message).toMatch(/^AssertionError: expected[\s\S]*\+ {3}"a": 1,\n {2}\}$/);
    expect(got.get("src/a.test.ts > top")?.message).toBe("Error: boom\nsecond line");
    expect(got.get("src/bad.test.ts")?.name).toBe(BROKEN);
  });

  it("Jest", () => {
    const got = read("jest", jestOut, jestErr);
    expect(short(got)).toEqual([
      "failed src/a.test.js > math > breaks @/w/j/src/a.test.js:8",
      "failed src/a.test.js > top @/w/j/src/a.test.js:13",
      "failed src/bad.test.js @src/bad.test.js:1",
      "passed src/a.test.js > math > adds > things",
      "skipped src/a.test.js > math > later",
    ]);
    expect(got.get("src/a.test.js > math > breaks")?.message).toBe("Error: expect(received).toEqual(expected) // deep equality\n\nExpected: 3\nReceived: 2");
    expect(got.get("src/bad.test.js")?.message).toMatch(/^Cannot find module '.\/missing'/);
    expect(reader("jest", new Map()).hides?.(jestOut)).toBe(true);
    // With several projects, and on Windows.
    const json = JSON.stringify({ numFailedTests: 0, testResults: [{ name: "C:\\w\\web\\b.test.js", status: "passed", message: "", assertionResults: [{ ancestorTitles: [], title: "x", status: "passed", failureMessages: [] }] }] });
    expect(short(read("jest", json, "PASS my web web\\b.test.js (5.1 s)"))).toEqual(["passed web/b.test.js > x"]);
  });

  it("Cargo", () => {
    const got = read("cargo", cargoOut);
    expect(short(got)).toEqual(["failed tests::bad @src/lib.rs:6", "passed tests::good", "passed tests::panics", "skipped tests::later"]);
    expect(got.get("tests::bad")?.message).toMatch(/^hi\n[\s\S]*failed: sum\n {2}left: 1\n right: 2$/);
  });

  it("Go", () => {
    const got = read("go", goOut, "", { module: "ex.com/g" });
    expect(short(got)).toEqual(["failed ./sub TestBad", "failed ./sub TestBad/inner_one @sub/a_test.go:5", "passed ./sub TestGood", "skipped ./sub TestLater"]);
    expect(got.get("./sub TestBad/inner_one")?.message).toBe("a_test.go:5: got 1\n    want 2");
  });

  it("Go, when a package doesn't build", () => {
    const lines = [
      { ImportPath: "ex.com/g/sub [ex.com/g/sub.test]", Action: "build-output", Output: "# ex.com/g/sub\n" },
      { ImportPath: "ex.com/g/sub [ex.com/g/sub.test]", Action: "build-output", Output: "sub/a_test.go:3:2: undefined: x\n" },
      { Action: "fail", Package: "ex.com/g/sub", Elapsed: 0 },
    ];
    expect(short(read("go", lines.map((l) => JSON.stringify(l)).join("\n"), "", { module: "ex.com/g" }))).toEqual(["failed ./sub @sub/a_test.go:3"]);
  });

  it("pytest", () => {
    const got = read("pytest", pytestOut);
    expect(short(got)).toEqual([
      "failed tests/test_a.py::TestX::test_bad @tests/test_a.py:6",
      "passed tests/test_a.py::TestX::test_good",
      "passed tests/test_a.py::test_many[a b]",
      "passed tests/test_a.py::test_many[c]",
      "skipped tests/test_a.py::test_later",
    ]);
    expect(got.get("tests/test_a.py::TestX::test_bad")?.message).toContain("AssertionError: nope");
  });

  it("unittest and Django", () => {
    const got = read("unittest", "", unittestErr);
    expect(short(got)).toEqual(["failed test_u.T.test_bad @/w/u/test_u.py:6", "passed test_u.T.test_good", "skipped test_u.T.test_later"]);
    expect(got.get("test_u.T.test_bad")).toMatchObject({ file: "test_u.py", group: "test_u.T" });
    expect(read("django", "", "test_x (shop.tests.test_cart.CartTest) ... ok").get("shop.tests.test_cart.CartTest.test_x")?.file).toBe("shop/tests/test_cart.py");
  });
});

describe("finding a project's tests", () => {
  const suites = (files: Record<string, string>) => findSuites(Object.keys(files), async (p) => files[p] ?? null);
  const names = async (files: Record<string, string>) => (await suites(files)).map((s) => s.id);

  it("reads what's there", async () => {
    expect(await names({ "package.json": '{"devDependencies":{"vitest":"5"}}', "src-tauri/Cargo.toml": "", "src-tauri/crates/x/Cargo.toml": "" })).toEqual(["vitest:", "cargo:src-tauri"]);
    expect(await names({ "package.json": '{"scripts":{"test":"jest"}}', "web/package.json": '{"scripts":{"test":"echo \\"Error: no test specified\\""}}', "bad/package.json": "{" })).toEqual(["jest:"]);
    expect(await names({ "package.json": '{"scripts":{"test":"mocha"}}' })).toEqual(["other:"]);
    expect(await names({ "go.mod": "module a.b/c\n", "x/x_test.go": "" })).toEqual(["go:"]);
    expect(await names({ "go.mod": "module a.b/c\n", "x/x.go": "" })).toEqual([]);
  });

  it("tells Python's runners apart", async () => {
    expect(await names({ "manage.py": "", "shop/tests.py": "", "requirements.txt": "pytest" })).toEqual(["django:"]);
    expect(await names({ "manage.py": "", "shop/tests.py": "", "pytest.ini": "" })).toEqual(["pytest:"]);
    expect(await names({ "pyproject.toml": '[project]\ndependencies=["pytest"]', "tests/test_a.py": "" })).toEqual(["pytest:"]);
    expect((await suites({ "app.py": "", "tests/unit/test_a.py": "", "tests/test_b.py": "" }))[0]).toMatchObject({ kind: "unittest", from: "tests", args: ["-m", "unittest", "discover", "-v", "-s", "tests"] });
    expect(await names({ "requirements.txt": "pytest", "app.py": "" })).toEqual([]);
  });

  it("finds the suite for a file", async () => {
    const all = await suites({ "package.json": '{"devDependencies":{"vitest":"5"}}', "web/package.json": '{"devDependencies":{"vitest":"5"}}', "Cargo.toml": "" });
    expect(suiteFor(all, "web/src/a.test.tsx")?.id).toBe("vitest:web");
    expect(suiteFor(all, "website/a.spec.ts")?.id).toBe("vitest:");
    expect(suiteFor(all, "src/a.rs")?.id).toBe("cargo:");
    expect(suiteFor(all, "src/a.ts")).toBeNull();
  });
});

describe("one test", () => {
  const suite = (kind: Kind, args: string[] = []): Suite => ({ id: kind, kind, dir: "", label: "", program: "", args });

  it("has a filter that means just it", () => {
    const [, , pattern] = argsForTest(suite("vitest"), "src/a.test.ts > math > adds > (things)");
    expect("math adds > (things)").toMatch(new RegExp(pattern));
    expect("math adds > (things) twice").not.toMatch(new RegExp(pattern));
    expect(argsForTest(suite("go"), "./sub TestBad/inner_one")).toEqual(["test", "-json", "-run", "^TestBad$/^inner_one$", "./sub"]);
    expect(argsForName(suite("go"), "sub/a_test.go", "TestBad")).toEqual(["test", "-json", "-run", "^TestBad$", "./sub"]);
    expect(argsForTest(suite("cargo", ["test"]), "a::b")).toEqual(["test", "a::b", "--", "--exact", "--include-ignored"]);
  });

  it("is found in the file", () => {
    expect(testsIn('describe("x", () => {\n  it("a \\"b\\"", f);\n  test.skip(`c`, f);\n  submit("no");\n', "vitest")).toEqual([{ line: 2, name: 'a "b"' }, { line: 3, name: "c" }]);
    expect(testsIn("fn no() {}\n#[test]\n#[cfg(unix)]\nfn yes() {}\n#[tokio::test]\nasync fn too() {}\nfn no2() {}", "cargo").map((d) => d.name)).toEqual(["yes", "too"]);
    expect(testsIn("class T:\n    async def test_a(self):\n    def helper(self):", "pytest")).toEqual([{ line: 2, name: "test_a" }]);
    expect(testsIn("func TestA(t *testing.T) {\nfunc helper() {", "go")).toEqual([{ line: 1, name: "TestA" }]);
  });

  it("leaves the others' results alone", () => {
    const before = read("vitest", vitestOut, vitestErr);
    const now = new Map(before);
    const r = reader("vitest", now);
    for (const l of [" ✓ src/a.test.ts > math > breaks 1ms", " ↓ src/a.test.ts > top", " ↓ src/a.test.ts > math > adds > things", " ↓ src/new.test.ts > other"]) r.line(l, "out");
    const after = afterPart(before, now);
    expect(after.get("src/a.test.ts > math > breaks")?.status).toBe("passed");
    expect(after.get("src/a.test.ts > top")).toBe(before.get("src/a.test.ts > top"));
    expect(after.get("src/a.test.ts > math > adds > things")?.status).toBe("passed");
    expect(after.has("src/new.test.ts > other")).toBe(false);
  });

  it("knows its results", () => {
    const vitest = read("vitest", vitestOut, vitestErr).values();
    expect(resultsFor("vitest", vitest, "src/a.test.ts", "breaks").map((r) => r.status)).toEqual(["failed"]);
    expect(resultsFor("pytest", read("pytest", pytestOut).values(), "tests/test_a.py", "test_many")).toHaveLength(2);
    expect(resultsFor("go", read("go", goOut, "", { module: "ex.com/g" }).values(), "sub/a_test.go", "TestBad")).toHaveLength(1);
    const cargo = read("cargo", "test scm::tests::same ... ok\ntest pty::tests::same ... FAILED");
    expect(resultsFor("cargo", cargo.values(), "src/scm.rs", "same").map((r) => r.id)).toEqual(["scm::tests::same"]);
    expect(worst([...cargo.values()])?.status).toBe("failed");
  });
});

describe("debugging one test", () => {
  const suite = (kind: Kind, program: string, args: string[]): Suite => ({ id: kind, kind, dir: "", label: kind, program, args });
  const at = { name: "test: x", dir: "/w", python: "/w/.venv/bin/python", file: "/w/src/net/parse.rs" };
  const debug = (s: Suite, id: string) => debugConfigFor(s, argsForTest(s, id), at);

  it("runs the same test under the debugger, without its time limits", () => {
    expect(debug(suite("vitest", "npx", ["--no-install", "vitest", "run"]), "a.test.ts > x")?.runtimeArgs).toEqual([
      "--no-install", "vitest", "run", "a.test.ts", "-t", "^x$", "--no-file-parallelism", "--test-timeout=86400000", "--hook-timeout=86400000",
    ]);
    expect(debug(suite("jest", "npx", ["--no-install", "jest", "--json"]), "a.test.js > m > x")?.runtimeArgs?.slice(1, 6)).toEqual(["jest", "--runTestsByPath", "a.test.js", "-t", "^m (?:> )?x$"]);
    expect(debug(suite("pytest", "python", ["-m", "pytest", "-v"]), "t.py::x")).toMatchObject({ type: "python", python: at.python, module: "pytest", args: ["-v", "t.py::x"], cwd: "/w" });
    expect(debug(suite("django", "python", ["manage.py", "test"]), "a.B.x")).toMatchObject({ program: "manage.py", args: ["test", "a.B.x"], django: true });
    expect(debug(suite("go", "go", []), "./sub TestA/b")).toMatchObject({ goTest: true, program: "/w/sub", cwd: "/w/sub", args: ["-test.v", "-test.run", "^TestA$/^b$"] });
    expect(debug(suite("go", "go", []), ". TestA")).toMatchObject({ program: "/w" });
    expect(debug(suite("cargo", "cargo", ["test", "--no-fail-fast"]), "net::x")).toMatchObject({ cargoTest: { name: "net::x", exact: true, file: at.file } });
    expect(debug(suite("other", "npm", ["test"]), "x")).toBeNull();
  });

  it("finds a Rust test's program, and the one in this file when names repeat", () => {
    const built = [
      { path: "/t/lib-1", cwd: "/w", tests: ["net::lex::x", "net::parse::x", "xx"] },
      { path: "/t/my_api-2", cwd: "/w", tests: ["x"] },
    ];
    expect(pickCargoTest(built, { name: "x", exact: false, file: "/w/src/net/parse.rs" })?.test).toBe("net::parse::x");
    expect(pickCargoTest(built, { name: "x", exact: false, file: "/w/tests/my-api.rs" })?.path).toBe("/t/my_api-2");
    expect(pickCargoTest(built, { name: "net::lex::x", exact: true })?.path).toBe("/t/lib-1");
    expect(pickCargoTest(built, { name: "gone", exact: false })).toBeNull();
  });
});
