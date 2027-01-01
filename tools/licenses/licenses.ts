// Writes THIRD_PARTY_LICENSES.txt: the license of everything that ships inside
// Perihelion, which Help → Third-Party Licenses shows.
//
//   node tools/licenses/licenses.ts            write it
//   node tools/licenses/licenses.ts --check    say whether it's up to date (a release asks)
//
// That's the npm packages that aren't only for development, the file icons, the
// Rust crates in the Mac and Windows apps, and Rust's own library.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { mitText, pick, write, type Part } from "./lib.ts";

const ROOT = join(import.meta.dirname, "../..");
const FILE = join(ROOT, "THIRD_PARTY_LICENSES.txt");
const TARGETS = ["aarch64-apple-darwin", "x86_64-pc-windows-msvc"];
/** Built into the app, though npm has it as a development package. */
const ALSO = ["material-icon-theme"];
/** Packages that leave their license out, and one from the same project that has it. */
const SAME_AS: Record<string, string> = {
  "@tauri-apps/plugin-dialog": "@tauri-apps/api",
  "@tauri-apps/plugin-opener": "@tauri-apps/api",
  "alloc-stdlib": "alloc-no-stdlib",
  // The MPL names nobody, so any copy of it will do.
  selectors: "cssparser",
};

interface Found extends Omit<Part, "text"> {
  folder: string;
  authors: string[];
}

const web = (url: string) => url.replace(/^git\+/, "").replace(/^(git|ssh):\/\/(git@)?/, "https://").replace(/\.git$/, "");

function npm(): Found[] {
  const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")).packages as Record<string, { dev?: boolean }>;
  const at = Object.keys(lock).filter((k) => k && (!lock[k].dev || ALSO.includes(k.replace("node_modules/", ""))));
  return at.map((k) => {
    const folder = join(ROOT, k);
    const p = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    const repo = typeof p.repository === "string" ? p.repository : p.repository?.url;
    return { name: p.name, version: p.version, license: p.license, link: web(repo?.includes("://") ? repo : `https://www.npmjs.com/package/${p.name}`), folder, authors: [] };
  });
}

interface Metadata {
  packages: { id: string; name: string; version: string; license: string | null; repository: string | null; manifest_path: string; authors: string[] }[];
  resolve: { root: string; nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[] };
}

/** What the program is built from, without what only builds or tests it. */
function crates(target: string): Found[] {
  const out = execFileSync("cargo", ["metadata", "--locked", "--format-version", "1", "--filter-platform", target], { cwd: join(ROOT, "src-tauri"), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  const { packages, resolve }: Metadata = JSON.parse(out);
  const nodes = new Map(resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set([resolve.root]);
  for (const id of seen) for (const d of nodes.get(id)!.deps) if (d.dep_kinds.some((k) => k.kind === null)) seen.add(d.pkg);
  seen.delete(resolve.root);
  return packages
    .filter((p) => seen.has(p.id))
    .map((p) => ({ name: p.name, version: p.version, license: p.license ?? "see below", link: web(p.repository ?? `https://crates.io/crates/${p.name}`), folder: dirname(p.manifest_path), authors: p.authors }));
}

/** Every file's path inside a folder, with / between the parts. */
const filesIn = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(folder, join(e.parentPath, e.name)).replaceAll("\\", "/"));

function collect(): Part[] {
  const all = new Map([...npm(), ...TARGETS.flatMap(crates)].map((f) => [`${f.name} ${f.version}`, f]));
  const filesOf = (f: Found) => pick(f.license, filesIn(f.folder)).map((name) => readFileSync(join(f.folder, name), "utf8").trim());
  const missing: string[] = [];
  const parts = [...all.values()].map(({ folder, authors, ...f }): Part => {
    let texts = filesOf({ folder, authors, ...f });
    if (!texts.length && SAME_AS[f.name]) {
      const other = [...all.values()].find((o) => o.name === SAME_AS[f.name]);
      if (other) texts = filesOf(other);
    }
    // Some only name the MIT license. Its words are always the same, except whose it is.
    if (!texts.length && /\bMIT\b(?!-)/.test(f.license)) texts = [mitText(authors.map((a) => a.replace(/ *<.*>/, "")).join(", ") || `the ${f.name} authors`)];
    if (!texts.length) missing.push(`${f.name} ${f.version} (${f.license})`);
    return { ...f, text: texts.join("\n\n") };
  });
  if (missing.length) throw new Error(`No license text for ${missing.join(", ")}: find it, and add it to SAME_AS`);
  parts.push({ name: "Rust's standard library", version: "", license: "MIT OR Apache-2.0", link: "https://github.com/rust-lang/rust", text: mitText("The Rust Project Contributors") });
  return parts;
}

const text = write(collect());
const now = existsSync(FILE) ? readFileSync(FILE, "utf8").replace(/\r\n/g, "\n") : "";
if (!process.argv.includes("--check")) {
  writeFileSync(FILE, text);
  console.log(now === text ? "THIRD_PARTY_LICENSES.txt was up to date" : "Wrote THIRD_PARTY_LICENSES.txt");
} else if (now !== text) {
  console.error("THIRD_PARTY_LICENSES.txt is out of date: run `node tools/licenses/licenses.ts` and commit it");
  process.exit(1);
}
