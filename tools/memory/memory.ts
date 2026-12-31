// How much memory Perihelion uses, by process, language servers included: run
// it before and after a change that's meant to save some (macOS only).
//
//   node tools/memory/memory.ts [--low] [path/to/Perihelion.app]
//
// It opens a copy with its own settings and a made-up TypeScript project, so
// your Perihelion and its windows are left alone, and prints Activity Monitor's
// number ("footprint") with the folder open, with twelve files open, with three
// full terminals too, and with the window snoozed. --low turns on low memory
// mode. About a minute. Numbers vary by 10% or so between runs.

import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
const app = resolve(process.argv.slice(2).find((a) => a !== "--low") ?? join(ROOT, "release/Perihelion.app"));
if (process.platform !== "darwin") throw new Error("This one uses macOS's footprint command.");
if (!existsSync(app)) throw new Error(`There's no ${app}. Build it with: npm run release -- --rehearse`);

const dir = realpathSync(mkdtempSync(join(tmpdir(), "perihelion-memory-")));
const [home, project, out, copy] = ["home", "project", "out", "PerihelionMemory.app"].map((n) => join(dir, n));
for (const d of [join(home, ".perihelion/modules"), join(project, "node_modules"), out]) mkdirSync(d, { recursive: true });

for (let i = 0; i < 12; i++)
  writeFileSync(join(project, `f${i}.ts`), Array.from({ length: 700 }, (_, k) => `export function f${k}(x: number): string {\n  return \`\${x + ${k}}\`;\n}\n`).join(""));
writeFileSync(join(project, "tsconfig.json"), '{ "include": ["*.ts"] }');
symlinkSync(join(ROOT, "node_modules/typescript"), join(project, "node_modules/typescript"));

writeFileSync(join(home, ".perihelion/settings.json"), JSON.stringify({ lowMemory: process.argv.includes("--low") }));
// Every new shell fills its terminal: 12,000 lines of 100 letters.
writeFileSync(join(home, ".zprofile"), `yes ${"perihelion".repeat(10)} | head -n 12000\n`);

// A module of its own drives the copy, and leaves a file for each moment to measure.
writeFileSync(
  join(home, ".perihelion/modules/memory.js"),
  `export default { name: "Memory", activate(peri) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const say = async (name) => { await peri.api.writeFile(${JSON.stringify(out)} + "/" + name, "now"); await wait(4000); };
  setTimeout(async () => {
    await wait(3000); await say("folder open");
    for (let i = 0; i < 12; i++) { await peri.openFile(${JSON.stringify(project)} + "/f" + i + ".ts"); await wait(400); }
    await wait(9000); await say("12 files open");
    for (let i = 0; i < 3; i++) { await peri.runCommand("terminal.new"); await wait(1500); }
    await wait(2000); await say("3 terminals");
    await peri.runCommand("window.snooze"); await wait(6000); await say("snoozing");
  }, 500);
} };`,
);

cpSync(app, copy, { recursive: true, verbatimSymlinks: true });
const plist = join(copy, "Contents/Info.plist");
execFileSync("plutil", ["-replace", "CFBundleIdentifier", "-string", "com.masonkimball.perihelion.memory", plist]);
for (const key of ["CFBundleURLTypes", "CFBundleDocumentTypes"]) spawnSync("plutil", ["-remove", key, plist]);
execFileSync("codesign", ["--force", "--deep", "-s", "-", copy], { stdio: "ignore" });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const processes = () =>
  execFileSync("ps", ["-axo", "pid=,ppid=,args="], { encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\n")
    .flatMap((l) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
      return m ? [{ pid: Number(m[1]), parent: Number(m[2]), args: m[3] }] : [];
    });

function footprint(pid: number): number {
  const m = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(spawnSync("footprint", [String(pid)], { encoding: "utf8" }).stdout);
  return m ? Number(m[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2] as "KB"] : 0;
}

const nameOf = (args: string) => {
  const web = /com\.apple\.WebKit\.(\w+)/.exec(args);
  if (web) return { WebContent: "the page", GPU: "drawing", Networking: "network" }[web[1]] ?? web[1];
  const script = args.split(" ").find((a) => /\.(m?js|cjs)$/.test(a));
  return basename(script ?? args.split(" ")[0]) + (/partialSemantic/.test(args) ? " (second)" : "");
};

const before = new Set(processes().map((p) => p.pid));
let main: number | undefined;
try {
  execFileSync("open", ["-g", "-n", "-F", "--env", `HOME=${home}`, "--env", `CFFIXED_USER_HOME=${home}`, copy, "--args", project]);
  for (const moment of ["folder open", "12 files open", "3 terminals", "snoozing"]) {
    for (const end = Date.now() + 45_000; !existsSync(join(out, moment)); await wait(100)) if (Date.now() > end) throw new Error(`It never got to "${moment}".`);
    const all = processes();
    main ??= all.find((p) => p.args.startsWith(copy))?.pid;
    if (!main) throw new Error("The copy has stopped.");
    const family = new Set([main]);
    for (let size = 0; size !== family.size; ) {
      size = family.size;
      for (const p of all) if (family.has(p.parent)) family.add(p.pid);
    }
    // (WebKit's processes belong to launchd; new ones since the start are the copy's.)
    const mine = all.filter((p) => family.has(p.pid) || (!before.has(p.pid) && /com\.apple\.WebKit\./.test(p.args)));
    const sizes = mine.map((p) => ({ name: nameOf(p.args), mb: Math.round(footprint(p.pid)) })).sort((a, b) => b.mb - a.mb);
    console.log(`${moment.padEnd(14)} ${String(sizes.reduce((n, s) => n + s.mb, 0)).padStart(5)} MB   ${sizes.map((s) => `${s.name} ${s.mb}`).join(", ")}`);
  }
} finally {
  main ??= processes().find((p) => p.args.startsWith(copy))?.pid;
  if (main) process.kill(main);
  await wait(1000);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
