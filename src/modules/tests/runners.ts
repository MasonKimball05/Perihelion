// Which tests a project has, and the command for all of them, one of them or
// one in the editor. Pure: `files` is every file in the project (relative, no
// .gitignored ones) and `read` gets a file's text. Tested in tests.test.ts.

export type Kind = "vitest" | "jest" | "cargo" | "go" | "pytest" | "unittest" | "django" | "other";

export interface Suite {
  id: string;
  kind: Kind;
  /** Where it runs, relative to the project ("" for its top folder). */
  dir: string;
  label: string;
  /** "python" stands for the project's own Python (state.ts finds it). */
  program: string;
  args: string[];
  /** go.mod's module name, which every package's name starts with. */
  module?: string;
  /** unittest: the folder its tests are in, relative to `dir`. */
  from?: string;
}

const MOST = 8;
const JEST = ["--json", "--verbose"];
const depth = (path: string) => path.split("/").length;
const folderOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const under = (dir: string, path: string) => !dir || path.startsWith(dir + "/");
export const join = (dir: string, path: string) => (dir && path ? `${dir}/${path}` : dir || path);

/** The folders (at most two down) holding a file called `name`, without those inside another one. */
function foldersWith(files: string[], names: string[]): string[] {
  const dirs = [...new Set(files.filter((f) => depth(f) <= 3 && names.includes(f.slice(f.lastIndexOf("/") + 1))).map(folderOf))];
  return dirs.sort((a, b) => a.length - b.length).filter((d, i, all) => !all.slice(0, i).some((up) => under(up, d)));
}

const PY_TEST = /(^|\/)(test_\w+|\w+_test|tests)\.py$/;

/** The deepest folder all of these files are in. */
function commonFolder(files: string[]): string {
  let parts = folderOf(files[0]).split("/").filter(Boolean);
  for (const f of files) while (parts.length && !under(parts.join("/"), f)) parts = parts.slice(0, -1);
  return parts.join("/");
}

export async function findSuites(files: string[], read: (path: string) => Promise<string | null>): Promise<Suite[]> {
  const out: Suite[] = [];
  const add = (kind: Kind, name: string, dir: string, program: string, args: string[], more: Partial<Suite> = {}) =>
    out.push({ id: `${kind}:${dir}`, kind, dir, label: dir ? `${name} (${dir})` : name, program, args, ...more });

  // Every package.json, not just the outer one: a monorepo's packages each have tests.
  for (const f of files.filter((f) => depth(f) <= 3 && /(^|\/)package\.json$/.test(f))) {
    let p: { scripts?: Record<string, string>; dependencies?: object; devDependencies?: object };
    try {
      p = JSON.parse((await read(f)) ?? "");
    } catch {
      continue;
    }
    const uses = (name: string) => name in (p.devDependencies ?? {}) || name in (p.dependencies ?? {});
    if (uses("vitest")) add("vitest", "Vitest", folderOf(f), "npx", ["--no-install", "vitest", "run", "--reporter=verbose"]);
    // A script that is Jest, whatever its options: run it as it's written, but with results to read.
    else if (/(^|[\s/])(jest|react-scripts test)(\s[^&|;]*)?$/.test(p.scripts?.test ?? "")) add("jest", "Jest", folderOf(f), "npm", ["test", "--silent", "--", ...JEST, "--ci=false"]);
    else if (uses("jest")) add("jest", "Jest", folderOf(f), "npx", ["--no-install", "jest", ...JEST]);
    else if (p.scripts?.test && !/no test specified/.test(p.scripts.test)) add("other", "npm test", folderOf(f), "npm", ["test", "--silent"]);
  }
  for (const dir of foldersWith(files, ["Cargo.toml"])) add("cargo", "Cargo", dir, "cargo", ["test", "--no-fail-fast"]);
  for (const dir of foldersWith(files, ["go.mod"])) {
    if (!files.some((f) => under(dir, f) && f.endsWith("_test.go"))) continue;
    const module = /^module\s+(\S+)/m.exec((await read(join(dir, "go.mod"))) ?? "")?.[1] ?? "";
    add("go", "Go", dir, "go", ["test", "-json", "./..."], { module });
  }

  const python = files.filter((f) => PY_TEST.test(f));
  const projects = foldersWith(files, ["manage.py", "pyproject.toml", "pytest.ini", "conftest.py", "requirements.txt", "setup.py", "setup.cfg", "tox.ini"]);
  for (const dir of projects.length ? projects : python.length ? [""] : []) {
    const mine = python.filter((f) => under(dir, f));
    if (!mine.length) continue;
    const text = async (name: string) => (files.includes(join(dir, name)) ? ((await read(join(dir, name))) ?? "") : "");
    const named = await Promise.all(["pyproject.toml", "setup.cfg", "tox.ini", "requirements.txt", "requirements-dev.txt", "dev-requirements.txt"].map(text));
    const django = files.includes(join(dir, "manage.py"));
    const set = files.includes(join(dir, "pytest.ini")) || /\[tool[.:]pytest/.test(named.slice(0, 3).join("\n"));
    if (set || (!django && (files.includes(join(dir, "conftest.py")) || /\bpytest\b/.test(named.join("\n"))))) {
      add("pytest", "pytest", dir, "python", ["-m", "pytest", "-v", "--tb=short", "--color=no"]);
    } else if (django) add("django", "Django", dir, "python", ["manage.py", "test", "-v", "2"]);
    else {
      const from = commonFolder(mine.map((f) => (dir ? f.slice(dir.length + 1) : f)));
      add("unittest", "unittest", dir, "python", ["-m", "unittest", "discover", "-v", ...(from ? ["-s", from] : [])], { from });
    }
  }
  return out.slice(0, MOST);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** The arguments that run one test from the results. */
export function argsForTest(s: Suite, id: string): string[] {
  switch (s.kind) {
    case "vitest": {
      const [file, ...names] = id.split(" > ");
      // Its filter sees the names with only spaces between, but a name can have a " > " of its own.
      return names.length ? [...s.args, file, "-t", `^${names.map(escape).join(" (?:> )?")}$`] : [...s.args, file];
    }
    case "jest": {
      const [file, ...names] = id.split(" > ");
      return [...s.args, "--runTestsByPath", file, ...(names.length ? ["-t", `^${names.map(escape).join(" (?:> )?")}$`] : [])];
    }
    case "cargo":
      return [...s.args, id, "--", "--exact", "--include-ignored"];
    case "go": {
      const [pkg, test = ""] = id.split(" ", 2);
      return ["test", "-json", ...(test ? ["-run", goPattern(test)] : []), pkg];
    }
    case "pytest":
      return [...s.args, id];
    case "unittest":
      return [...s.args, "-k", `*${id}`];
    case "django":
      return [...s.args, id];
    case "other":
      return s.args;
  }
}
const goPattern = (test: string) => test.split("/").map((t) => `^${escape(t)}$`).join("/");

/** The arguments that run the test called `name` in `file` (relative to the suite), from the editor. */
export function argsForName(s: Suite, file: string, name: string): string[] {
  switch (s.kind) {
    case "vitest":
      return [...s.args, file, "-t", `(?:^| )${escape(name)}$`];
    case "jest":
      return [...s.args, "--runTestsByPath", file, "-t", `(?:^| )${escape(name)}$`];
    case "cargo":
      return [...s.args, name];
    case "go":
      return ["test", "-json", "-run", goPattern(name), `./${folderOf(file)}`];
    case "pytest":
      return [...s.args, file, "-k", name];
    case "unittest":
      return [...s.args, "-k", `*.${name}`];
    case "django":
      return [...s.args, "-k", name];
    case "other":
      return s.args;
  }
}

/** The suite a file's tests belong to: the closest one around it that reads its language. */
export function suiteFor(suites: Suite[], file: string): Suite | null {
  const kinds: Kind[] = /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) || /(^|\/)__tests__\/.*\.[cm]?[jt]sx?$/.test(file) ? ["vitest", "jest"] : file.endsWith(".rs") ? ["cargo"] : file.endsWith("_test.go") ? ["go"] : PY_TEST.test(file) ? ["pytest", "django", "unittest"] : [];
  const mine = suites.filter((s) => kinds.includes(s.kind) && under(s.dir, file));
  return mine.sort((a, b) => b.dir.length - a.dir.length)[0] ?? null;
}

export interface Definition {
  /** 1-based. */
  line: number;
  name: string;
}

/** The tests written in a file. */
export function testsIn(text: string, kind: Kind): Definition[] {
  const out: Definition[] = [];
  let marked = false; // Rust: the line above said #[test]
  text.split(/\r\n|\r|\n/).forEach((l, i) => {
    let name: string | undefined;
    if (kind === "vitest" || kind === "jest") name = /^\s*(?:it|test)(?:\.\w+)*\(\s*(["'`])((?:\\.|(?!\1).)+)\1/.exec(l)?.[2].replace(/\\(.)/g, "$1");
    else if (kind === "go") name = /^func (Test\w*)\(/.exec(l)?.[1];
    else if (kind === "cargo") {
      if (/^\s*#\[(?:\w+::)*test\b/.test(l)) marked = true;
      const fn = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)/.exec(l)?.[1];
      if (fn && marked) name = fn;
      if (fn) marked = false;
    } else if (kind !== "other") name = /^\s*(?:async\s+)?def (test\w*)\(/.exec(l)?.[1];
    if (name) out.push({ line: i + 1, name });
  });
  return out;
}
