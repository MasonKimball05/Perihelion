// Reads what test runners print, line by line as it comes: which tests ran,
// how they went, and for a failure what it said and where. Each reader is
// written against the runner's real output (tests.test.ts has it).

import type { Kind } from "./runners";

export type Status = "running" | "passed" | "failed" | "skipped";

export interface TestResult {
  /** What the runner calls it; unique in its suite. */
  id: string;
  /** What it's listed under: its file, module or class. */
  group: string;
  name: string;
  status: Status;
  /** Relative to the suite's folder, when the runner says. */
  file: string | null;
  message?: string;
  /** Where it failed (the path as printed: absolute, or relative to the suite). */
  at?: { path: string; line: number };
}

/** A failure to even load a file is listed as a test of its own. */
export const BROKEN = "Couldn't run";
const MOST_MESSAGE = 8000;

export interface Reader {
  line(text: string, stream: "out" | "err"): void;
  /** The output has ended. */
  end(): void;
  /** True for a line that's only for Perihelion to read, not to show. */
  hides?(text: string): boolean;
}

export function reader(kind: Kind, results: Map<string, TestResult>, opts: { module?: string; from?: string } = {}): Reader {
  const put = (r: TestResult) => {
    const was = results.get(r.id);
    results.set(r.id, { ...was, ...r, message: r.message ?? was?.message, at: r.at ?? was?.at });
  };
  const fail = (id: string, lines: string[], at?: TestResult["at"]) => {
    const r = results.get(id);
    const message = lines.join("\n").replace(/^\s*\n|\s+$/g, "").slice(0, MOST_MESSAGE);
    if (r) results.set(id, { ...r, status: "failed", message: message || r.message, at: at ?? r.at });
  };
  if (kind === "vitest") return vitest(put, fail);
  if (kind === "jest") return jest(put, fail);
  if (kind === "cargo") return cargo(put, fail);
  if (kind === "go") return go(results, put, opts.module ?? "");
  if (kind === "pytest") return pytest(results, put, fail);
  if (kind === "unittest" || kind === "django") return unittest(put, fail, opts.from ?? "");
  return { line() {}, end() {} };
}

type Put = (r: TestResult) => void;
type Fail = (id: string, lines: string[], at?: TestResult["at"]) => void;

function vitest(put: Put, fail: Fail): Reader {
  const parts = (id: string) => {
    const [file, ...names] = id.split(" > ");
    return { id, file, group: file, name: names.join(" > ") };
  };
  /** With several projects, each line starts with its name: "|web| src/…". */
  const plain = (s: string) => s.replace(/^\|[^|]+\| /, "");
  let last: string | null = null; // the failed test whose "→ reason" lines come next
  // A failure's block on stderr: one or more " FAIL " headings, then the error they share.
  let heads: string[] = [];
  let lines: string[] = [];
  let at: TestResult["at"];
  let placed = false;
  const done = () => {
    for (const h of heads) fail(h, lines, at);
    heads = [];
    lines = [];
    at = undefined;
    placed = false;
  };
  return {
    line(text, stream) {
      if (stream === "out") {
        const m = /^ +([✓√×↓]) (.+ > .+?)(?: \d+ms)?$/.exec(text);
        if (m) {
          const p = parts(plain(m[2]));
          put({ ...p, status: m[1] === "×" ? "failed" : m[1] === "↓" ? "skipped" : "passed" });
          last = m[1] === "×" ? p.id : null;
        } else if (last && /^ +→ /.test(text)) {
          fail(last, [text.replace(/^ +→ /, "")]);
          last = null;
        }
        return;
      }
      const head = /^ FAIL {2}(.+)$/.exec(text);
      if (head) {
        if (lines.some((l) => l.trim())) done();
        const id = plain(head[1]);
        const file = /^(.+?) \[ .+ \]$/.exec(id)?.[1];
        if (file) put({ id: file, file, group: file, name: BROKEN, status: "failed" });
        heads.push(file ?? id);
      } else if (/^⎯{3,}/.test(text)) done();
      else if (heads.length) {
        const where = /^ ❯ (?:.+ )?(\S+?):(\d+):\d+$/.exec(text);
        if (where) {
          // The first place in the test's own file beats one deeper in the code.
          const own = heads[0].startsWith(where[1]);
          if (!at || (own && !heads[0].startsWith(at.path))) at = { path: where[1], line: Number(where[2]) };
          placed = true;
        } else if (!placed) lines.push(text); // after the place come the lines of code around it
      }
    },
    end: done,
  };
}

interface JestFile {
  name: string;
  status: string;
  message: string;
  assertionResults: { ancestorTitles: string[]; title: string; status: string; failureMessages: string[] | null }[];
}

/** Jest says how everything went at the end, as one line of JSON; its headings on stderr have the files' short names. */
function jest(put: Put, fail: Fail): Reader {
  const hides = (text: string) => text.startsWith('{"num') && text.includes('"testResults"');
  const headings: string[] = [];
  let json = "";
  const slashes = (path: string) => path.replace(/\\/g, "/");
  /** A heading can start with its project's name, so try it without the first words too. */
  const short = (path: string) => {
    const all = headings.flatMap((h) => h.split(" ").map((_, i, words) => words.slice(i).join(" "))).filter((h) => h && path.endsWith("/" + h));
    return all.sort((a, b) => b.length - a.length)[0] ?? path;
  };
  return {
    hides,
    line(text, stream) {
      if (stream === "out" && hides(text)) json = text;
      const m = stream === "err" && /^(?:PASS|FAIL)\s+(.+?)(?: \([\d.]+ m?s\))?$/.exec(text);
      if (m) headings.push(slashes(m[1]));
    },
    end() {
      let files: JestFile[] = [];
      try {
        if (json) files = JSON.parse(json).testResults;
      } catch {
        return;
      }
      for (const f of files) {
        const path = slashes(f.name);
        const file = short(path);
        /** The first place in the test's own file, or else outside node_modules. */
        const place = (text: string): TestResult["at"] => {
          const all = [...slashes(text).matchAll(/^\s+at (?:.* \()?(?:file:\/\/)?((?:\/|[A-Za-z]:\/|\w)[^():]*):(\d+):\d+\)?$/gm)].map((m) => ({ path: m[1], line: Number(m[2]) }));
          return all.find((p) => p.path === path || p.path === file) ?? all.find((p) => !p.path.includes("node_modules/") && !p.path.startsWith("node:"));
        };
        for (const t of f.assertionResults) {
          const name = [...t.ancestorTitles, t.title].join(" > ");
          const id = `${file} > ${name}`;
          put({ id, file, group: file, name, status: t.status === "passed" ? "passed" : t.status === "failed" ? "failed" : "skipped" });
          const said = t.failureMessages?.[0] ?? "";
          if (t.status === "failed") fail(id, said.split("\n").filter((l) => !/^\s+at /.test(l)), place(said));
        }
        if (f.status === "failed" && !f.assertionResults.length) {
          put({ id: file, file, group: file, name: BROKEN, status: "failed" });
          fail(file, f.message.replace(/^\s*● Test suite failed to run\n/, "").split("\n").filter((l) => !/^\s+at /.test(l)).map((l) => l.replace(/^ {4}/, "")), place(f.message));
        }
      }
    },
  };
}

function cargo(put: Put, fail: Fail): Reader {
  let of: string | null = null;
  let lines: string[] = [];
  let at: TestResult["at"];
  const done = () => {
    if (of) fail(of, lines, at);
    of = null;
    lines = [];
    at = undefined;
  };
  return {
    line(text, stream) {
      if (stream === "err") return;
      const m = /^test (.+?)(?: - should panic)? \.\.\. (ok|FAILED|ignored)\b/.exec(text);
      if (m) {
        const cut = m[1].lastIndexOf("::");
        const doc = /^(\S+\.rs) - /.exec(m[1])?.[1];
        put({ id: m[1], file: doc ?? null, group: doc ?? (cut < 0 ? "tests" : m[1].slice(0, cut)), name: cut < 0 || doc ? m[1] : m[1].slice(cut + 2), status: m[2] === "ok" ? "passed" : m[2] === "FAILED" ? "failed" : "skipped" });
        return;
      }
      const head = /^---- (.+?) stdout ----$/.exec(text);
      if (head) {
        done();
        of = head[1].replace(/ - should panic$/, "");
      } else if (/^(failures:|test result:)/.test(text)) done();
      else if (of) {
        const where = /panicked at (.+?):(\d+):\d+:$/.exec(text);
        if (where && !at) at = { path: where[1], line: Number(where[2]) };
        if (!/^note: run with `RUST_BACKTRACE/.test(text)) lines.push(text);
      }
    },
    end: done,
  };
}

function go(results: Map<string, TestResult>, put: Put, module: string): Reader {
  const said = new Map<string, string[]>();
  const say = (key: string, text: string) => said.set(key, [...(said.get(key) ?? []), text]);
  const place = (pkg: string) => (pkg === module ? "." : pkg.startsWith(module + "/") ? `./${pkg.slice(module.length + 1)}` : pkg);
  const inside = (pkg: string, file: string) => (place(pkg) === "." ? file : `${place(pkg).replace(/^\.\//, "")}/${file}`);
  return {
    line(text, stream) {
      if (stream === "err" || !text.startsWith("{")) return;
      let e: { Action?: string; Package?: string; ImportPath?: string; Test?: string; Output?: string };
      try {
        e = JSON.parse(text);
      } catch {
        return;
      }
      if (e.Action === "build-output") return say((e.ImportPath ?? "").split(" ")[0], e.Output ?? "");
      if (!e.Package) return;
      const id = e.Test ? `${place(e.Package)} ${e.Test}` : e.Package;
      if (e.Action === "output") {
        if (!/^\s*(=== |--- |PASS\n|FAIL\b|ok\s|exit status)/.test(e.Output ?? "")) say(id, e.Output ?? "");
        return;
      }
      const status = ({ run: "running", pass: "passed", fail: "failed", skip: "skipped" } as Record<string, Status>)[e.Action ?? ""];
      if (!status) return;
      const text_ = (said.get(id) ?? []).join("");
      const where = /^\s*(\S+\.go):(\d+)(?::\d+)?: /m.exec(text_);
      const message = text_.replace(/^ {4}/gm, "").trim().slice(0, MOST_MESSAGE);
      const more = status === "failed" ? { ...(message ? { message } : {}), ...(where ? { at: { path: where[1].includes("/") ? where[1].replace(/^\.\//, "") : inside(e.Package, where[1]), line: Number(where[2]) } } : {}) } : {};
      const group = place(e.Package) === "." ? module : place(e.Package).replace(/^\.\//, "");
      if (e.Test) put({ id, file: null, group, name: e.Test, status, ...more });
      // The package failed though none of its tests did: it doesn't build, or it crashed.
      else if (status === "failed" && ![...results.values()].some((r) => r.status === "failed" && r.id.startsWith(place(e.Package!) + " "))) {
        put({ id: place(e.Package), file: null, group, name: BROKEN, status, ...more });
      }
    },
    end() {},
  };
}

function pytest(results: Map<string, TestResult>, put: Put, fail: Fail): Reader {
  let of: string | null = null;
  let lines: string[] = [];
  const told = new Set<string>();
  const done = () => {
    if (of) {
      const file = of.split("::")[0];
      const places = lines.flatMap((l) => {
        const m = /^(\S.*?\.py):(\d+): /.exec(l);
        return m ? [{ path: m[1], line: Number(m[2]) }] : [];
      });
      const own = places.filter((p) => p.path === file);
      const list = own.length ? own : places;
      fail(of, lines, list[list.length - 1]);
      told.add(of);
    }
    of = null;
    lines = [];
  };
  return {
    line(text, stream) {
      if (stream === "err") return;
      const m = /^(\S.*?\.py)::(.+) (PASSED|FAILED|SKIPPED|ERROR|XFAIL|XPASS)(?: \(.*\))?\s*(?:\[ *\d+%\])?$/.exec(text);
      if (m && !of) {
        const status = m[3] === "PASSED" || m[3] === "XPASS" ? "passed" : m[3] === "FAILED" || m[3] === "ERROR" ? "failed" : "skipped";
        put({ id: `${m[1]}::${m[2]}`, file: m[1], group: m[1], name: m[2].replace(/::/g, " > "), status });
        return;
      }
      const head = /^_{3,} (.+?) _{3,}$/.exec(text);
      if (head) {
        done();
        const file = /^ERROR collecting (.+)$/.exec(head[1])?.[1];
        if (file) {
          put({ id: file, file, group: file, name: BROKEN, status: "failed" });
          of = file;
          return;
        }
        // The heading is "TestX.test_bad", without the file; failures come in the order they ran.
        const name = head[1].replace(/^ERROR at \w+ of /, "");
        const match = [...results.values()].find((r) => r.status === "failed" && !told.has(r.id) && r.id.slice(r.id.indexOf("::") + 2).replace(/::/g, ".") === name);
        of = match?.id ?? null;
      } else if (/^={3,} /.test(text)) done();
      else if (of) lines.push(text);
    },
    end: done,
  };
}

function unittest(put: Put, fail: Fail, from: string): Reader {
  const END = /(?:^|\s)(ok|FAIL|ERROR|skipped ['"].*|expected failure|unexpected success)$/;
  /** "test_x (mod.Class.test_x)", or before Python 3.11 "test_x (mod.Class)". */
  const parts = (name: string, inside: string) => {
    const id = inside.endsWith(`.${name}`) ? inside : `${inside}.${name}`;
    const names = id.split(".");
    const file = [...(from ? [from] : []), ...names.slice(0, -2)].join("/") + ".py";
    return { id, file, group: names.slice(0, -1).join("."), name };
  };
  let waiting: ReturnType<typeof parts> | null = null;
  let of: { id: string; file: string } | null = null;
  let lines: string[] = [];
  const done = () => {
    if (of) {
      const places = lines.flatMap((l) => {
        const m = /^\s+File "(.+)", line (\d+)/.exec(l);
        return m ? [{ path: m[1].replace(/\\/g, "/"), line: Number(m[2]) }] : [];
      });
      const own = places.filter((p) => p.path.endsWith("/" + of!.file));
      const list = own.length ? own : places;
      fail(of.id, lines, list[list.length - 1]);
    }
    of = null;
    lines = [];
  };
  return {
    line(text) {
      const head = /^(?:FAIL|ERROR): (\w+) \(([\w.]+)\)/.exec(text);
      if (head) {
        done();
        const p = parts(head[1], head[2]);
        put({ ...p, status: "failed" });
        of = p;
        return;
      }
      if (of) {
        if (/^={70}$|^Ran \d+ tests? in /.test(text)) done();
        else if (!/^-{70}$/.test(text)) lines.push(text);
        return;
      }
      const m = /^(\w+) \(([\w.]+)\)/.exec(text);
      if (m) waiting = parts(m[1], m[2]);
      // Its first line of documentation, or anything it printed, can come before how it went.
      const how = waiting && END.exec(text)?.[1];
      if (!waiting || !how) return;
      put({ ...waiting, status: how === "ok" || how === "expected failure" ? "passed" : how.startsWith("skipped") ? "skipped" : "failed" });
      waiting = null;
    },
    end: done,
  };
}

/**
 * The results after running only some tests: `now` started as a copy of
 * `before`. Vitest calls every test it left out skipped; those keep the result
 * they had.
 */
export function afterPart(before: Map<string, TestResult>, now: Map<string, TestResult>): Map<string, TestResult> {
  const ran = [...now.values()].some((r) => r.status !== "skipped" && before.get(r.id) !== r);
  const out = new Map<string, TestResult>();
  for (const [id, r] of now) {
    const was = before.get(id);
    if (r.status !== "skipped" || was === r) out.set(id, r);
    else if (was) out.set(id, was);
    else if (!ran) out.set(id, r); // the one you asked for is itself skipped
  }
  return out;
}

const WORST: Status[] = ["running", "failed", "skipped", "passed"];

/** The results for the test called `name` in `file` (relative to the suite): several when it's run with different values. */
export function resultsFor(kind: Kind, results: Iterable<TestResult>, file: string, name: string): TestResult[] {
  const folder = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  const stem = file.replace(/\.rs$/, "").replace(/\/(mod|lib|main)$/, "").split("/").pop()!;
  const all = [...results].filter((r) => {
    if (r.name === BROKEN) return false;
    if (kind === "cargo") return r.name === name;
    if (kind === "go") return r.id === `${folder ? `./${folder}` : "."} ${name}`;
    if (r.file !== file) return false;
    if (kind === "vitest" || kind === "jest") return r.name === name || r.name.endsWith(` > ${name}`);
    return r.name.replace(/\[.*\]$/, "").split(" > ").pop() === name;
  });
  if (kind !== "cargo" || all.length < 2) return all;
  const near = all.filter((r) => r.id.split("::").includes(stem));
  return near.length ? near : all;
}

export const worst = (list: TestResult[]): TestResult | null => [...list].sort((a, b) => WORST.indexOf(a.status) - WORST.indexOf(b.status))[0] ?? null;
