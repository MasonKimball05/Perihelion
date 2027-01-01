// Builds Perihelion's release: signed with the Developer ID, notarized, and put on
// GitHub, where every installed release looks for updates (src-tauri/src/updates.rs).
// Modelled on Eclipse's tools/release.py. docs/RELEASES.md walks through one.
//
//   npm run release -- --next-version        what the next version would be
//   npm run release -- --notes               what the release's page would say
//   npm run release -- --rehearse            put it together and open it; nothing's signed or sent
//   npm run release -- --notarize PROFILE    release/Perihelion.app, .zip and .dmg, ready to share
//   … --install                              and put it in /Applications
//   … --publish                              and on GitHub: every copy offers it within a day
//   npm run release -- --publish-built       publish what's in release/ already
//   … --minor / --major                      26.1.3.1 / 26.2.0.0 rather than 26.1.4.0
//
// Credentials stay in your Keychain: codesign uses the certificate there, and
// PROFILE is the name notarytool keeps your Apple sign-in under.

import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { buildNumber, nextVersion, notesFor, pageText, publishedVersions, type Bump } from "./lib.ts";

const ROOT = join(import.meta.dirname, "../..");
const OUT = join(ROOT, "release"); // (in .gitignore)
const APP = join(OUT, "Perihelion.app");
const ZIP = join(OUT, "Perihelion.zip");
const DMG = join(OUT, "Perihelion.dmg");
/** What's in release/: the commit it was built from, "+changes" if that wasn't all. */
const BUILT_FROM = join(OUT, "built-from.txt");
const REPO = "MasonKimball05/Perihelion";
const TEAM = "F4P3T9JYP2"; // (updates.rs's REQUIREMENT names it too)
const BUNDLE_ID = "com.masonkimball.perihelion";
const INSTALLED = "/Applications/Perihelion.app";
const LAUNCH_MS = 8000;
const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

class Stop extends Error {}
const stop = (why: string): never => {
  throw new Stop(why);
};

function attempt(command: string, ...args: string[]) {
  const r = spawnSync(command, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.error?.message ?? "").trim() };
}
/** A command's output; stops with what it said when it fails. */
function run(command: string, ...args: string[]): string {
  const r = attempt(command, ...args);
  return r.ok ? r.out : stop(`${command} ${args.slice(0, 2).join(" ")} failed:\n${(r.err || r.out).slice(-3000)}`);
}
/** One whose progress you want to see. */
function show(command: string, ...args: string[]) {
  if (spawnSync(command, args, { cwd: ROOT, stdio: "inherit" }).status !== 0) stop(`${command} ${args.slice(0, 2).join(" ")} failed`);
}

const plist = (app: string, key: string) => attempt("/usr/bin/plutil", "-extract", key, "raw", "-o", "-", join(app, "Contents/Info.plist")).out;
const head = () => attempt("git", "rev-parse", "HEAD").out;
const changed = () => attempt("git", "status", "--porcelain").out !== "";

// ---------------- what may go out ----------------

/** Why this checkout can't be published, or null. A release is built from a commit on GitHub, so anyone can see what's in it. */
function unpublishable(): string | null {
  if (changed()) return "the checkout has changes that aren't committed";
  if (!attempt("git", "fetch", "--quiet", "--tags", "origin", "main").ok) return "GitHub couldn't be reached";
  if (!attempt("git", "merge-base", "--is-ancestor", "HEAD", "origin/main").ok) return "the commit isn't on main on GitHub (merged and pushed)";
  const seen = attempt("gh", "repo", "view", REPO, "--json", "visibility", "--jq", ".visibility");
  if (!seen.ok) return `GitHub wouldn't say whether ${REPO} is public (${seen.err})`;
  if (seen.out !== "PUBLIC") return `${REPO} is private, so no installed Perihelion could download it. Make it public first (docs/RELEASES.md)`;
  return null;
}

function published() {
  const titles = attempt("gh", "release", "list", "-R", REPO, "--exclude-drafts", "-L", "1000", "--json", "name", "--jq", ".[].name");
  if (!titles.ok) stop(`Couldn't ask GitHub which versions are out: ${titles.err}`);
  return publishedVersions(titles.out.split("\n"));
}

// ---------------- putting it together ----------------

/** The oldest macOS the program runs on, from the program itself. */
function minimumMacos(app: string): string {
  const said = /minos (\S+)/.exec(run("otool", "-l", join(app, "Contents/MacOS/perihelion")));
  return said?.[1] ?? stop("The program doesn't say which macOS it needs");
}

function assemble(version: string, build: string): string {
  const from = head() + (changed() ? "+changes" : "");
  // Asked from src-tauri, where a .cargo/config.toml can say where builds go.
  const target = JSON.parse(run("sh", "-c", "cd src-tauri && cargo metadata --no-deps --format-version 1")).target_directory;
  console.log("Building Perihelion…");
  show("npx", "tauri", "build", "--bundles", "app");
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT);
  run("/usr/bin/ditto", join(target, "release/bundle/macos/Perihelion.app"), APP);
  // A test build's stand-ins for GitHub, codesign and spctl must never go out.
  if (readFileSync(join(APP, "Contents/MacOS/perihelion")).includes("PERIHELION_UPDATE_")) stop("This is a test build (--features update-test)");
  const minimum = minimumMacos(APP);
  // Tauri only takes three-part versions, so the real one goes in here: it's what the app reads back.
  for (const [key, value] of [["CFBundleShortVersionString", version], ["CFBundleVersion", build], ["LSMinimumSystemVersion", minimum]]) {
    run("/usr/bin/plutil", "-replace", key, "-string", value, join(APP, "Contents/Info.plist"));
  }
  writeFileSync(BUILT_FROM, from);
  return minimum;
}

/** The team's Developer ID certificate in the Keychain, by its hash (the same one can be there twice). */
function identity(): string {
  const listed = run("security", "find-identity", "-v", "-p", "codesigning");
  const found = [...listed.matchAll(/([0-9A-F]{40}) "(Developer ID Application: .*)"/g)].find((m) => m[2].includes(`(${TEAM})`));
  if (!found) return stop("A release needs the Developer ID Application certificate, and it isn't in this Mac's Keychain");
  console.log(`Signing with ${found[2]}`);
  return found[1];
}

function sign(app: string, who: string) {
  const how = who === "-" ? [] : ["--timestamp"];
  run("codesign", "--force", "--options", "runtime", ...how, "--entitlements", join(import.meta.dirname, "perihelion.entitlements"), "--sign", who, app);
  run("codesign", "--verify", "--deep", "--strict", app);
}

/**
 * Opened as people open it, and still running a few seconds later. It's a copy
 * under another ID, signed the same way: WebKit keeps an app's storage by ID
 * whatever HOME says, so the real one would leave this folder in your recents.
 */
async function checkLaunches(who: string) {
  const id = `${BUNDLE_ID}.releasecheck`;
  const home = mkdtempSync(join(tmpdir(), "perihelion-release-"));
  const copy = join(home, "Perihelion.app");
  run("/usr/bin/ditto", APP, copy);
  run("/usr/bin/plutil", "-replace", "CFBundleIdentifier", "-string", id, join(copy, "Contents/Info.plist"));
  run("/usr/bin/plutil", "-remove", "CFBundleURLTypes", join(copy, "Contents/Info.plist"));
  sign(copy, who);
  const child = spawn(join(copy, "Contents/MacOS/perihelion"), [home], { env: { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: tmpdir() }, stdio: "ignore" });
  const ended = new Promise<string>((done) => child.once("exit", (code, signal) => done(`${signal ?? code}`)));
  const early = await Promise.race([ended, new Promise<null>((done) => setTimeout(done, LAUNCH_MS, null))]);
  if (early === null) {
    child.kill();
    await ended;
  }
  for (const left of [home, ...["WebKit", "Caches"].map((d) => join(homedir(), "Library", d, id))]) rmSync(left, { recursive: true, force: true, maxRetries: 5 });
  // Only the installed Perihelion answers perihelion:// links, not the copies here.
  for (const app of [copy, APP]) attempt(LSREGISTER, "-u", app);
  if (early !== null) stop(`The app closed as soon as it opened (${early})`);
  console.log("It opens");
}

function makeDmg(who: string) {
  const folder = mkdtempSync(join(tmpdir(), "perihelion-dmg-"));
  run("/usr/bin/ditto", APP, join(folder, "Perihelion.app"));
  symlinkSync("/Applications", join(folder, "Applications"));
  run("hdiutil", "create", "-volname", "Perihelion", "-srcfolder", folder, "-format", "ULFO", "-ov", DMG);
  rmSync(folder, { recursive: true });
  run("codesign", "--force", "--timestamp", "--sign", who, DMG);
}

/** One round with Apple: the DMG, whose ticket covers the app inside it too. */
function notarize(profile: string) {
  console.log("Sending Perihelion.dmg to Apple for notarization (usually a few minutes)…");
  show("xcrun", "notarytool", "submit", DMG, "--keychain-profile", profile, "--wait");
  run("xcrun", "stapler", "staple", DMG);
  run("xcrun", "stapler", "staple", APP);
  console.log("Notarized");
}

function install() {
  if (existsSync(INSTALLED)) {
    if (plist(INSTALLED, "CFBundleIdentifier") !== BUNDLE_ID) stop(`${INSTALLED} isn't Perihelion; not touching it`);
    if (attempt("pgrep", "-f", `${INSTALLED}/Contents/`).ok) stop(`Quit Perihelion first (the release is in ${OUT})`);
    const kept = join(homedir(), "Library/Caches/perihelion/previous", `Perihelion-${plist(INSTALLED, "CFBundleVersion")}.app`);
    mkdirSync(dirname(kept), { recursive: true });
    rmSync(kept, { recursive: true, force: true });
    renameSync(INSTALLED, kept);
    console.log(`The copy that was there is in ${kept}`);
  }
  cpSync(APP, INSTALLED, { recursive: true, verbatimSymlinks: true });
  console.log(`Installed ${INSTALLED}`);
}

// ---------------- publishing ----------------

function publish() {
  const [version, build, minimum] = ["CFBundleShortVersionString", "CFBundleVersion", "LSMinimumSystemVersion"].map((k) => plist(APP, k));
  const why = unpublishable();
  if (why) stop(`Can't publish: ${why}`);
  if (readFileSync(BUILT_FROM, "utf8") !== head()) stop("release/ wasn't built from this commit, all of it: build it again with --notarize PROFILE --publish");
  for (const file of [APP, DMG]) if (!attempt("xcrun", "stapler", "validate", file).ok) stop(`${file} isn't notarized: build it again with --notarize PROFILE`);
  const page = join(OUT, "page.md");
  writeFileSync(page, pageText(notesFor(readFileSync(join(ROOT, "RELEASE_NOTES.md"), "utf8"), version), minimum));
  const tag = `release-${build}`;
  const about = ["--target", head(), "--title", `Perihelion ${version}`, "--notes-file", page];
  console.log(`Publishing ${tag} on GitHub…`);
  if (attempt("gh", "release", "view", tag, "-R", REPO, "--json", "isDraft", "--jq", ".isDraft").out === "true") {
    // An earlier try stopped partway: that draft's finished, not doubled.
    run("gh", "release", "upload", tag, ZIP, DMG, "-R", REPO, "--clobber");
    run("gh", "release", "edit", tag, "-R", REPO, "--draft=false", "--latest", ...about);
  } else run("gh", "release", "create", tag, ZIP, DMG, "-R", REPO, "--latest", ...about);
  console.log(`Published Perihelion ${version}: every installed release offers it within a day`);
}

async function main() {
  const { values: o } = parseArgs({
    options: {
      notarize: { type: "string" },
      install: { type: "boolean" },
      publish: { type: "boolean" },
      "publish-built": { type: "boolean" },
      rehearse: { type: "boolean" },
      minor: { type: "boolean" },
      major: { type: "boolean" },
      "next-version": { type: "boolean" },
      notes: { type: "boolean" },
    },
  });
  if (process.platform !== "darwin") stop("Perihelion's releases are for macOS, so they're built on a Mac");
  if (o.minor && o.major) stop("--minor or --major, not both");
  if (o.publish && !o.notarize) stop("--publish needs --notarize PROFILE: a release has to open on other Macs");
  if (o["publish-built"]) return existsSync(APP) ? publish() : stop("There's nothing in release/ yet");

  const bump: Bump = o.major ? "major" : o.minor ? "minor" : "week";
  const out = published();
  const version = nextVersion(bump, out, new Date().getFullYear());
  if (o["next-version"]) return console.log(`${out.length ? `${out.length} released so far` : "None released yet"}. Next: ${version}`);
  const notes = notesFor(readFileSync(join(ROOT, "RELEASE_NOTES.md"), "utf8"), version);
  if (o.notes) return console.log(`Perihelion ${version}\n\n${pageText(notes, "…")}`);

  // Said now, not after ten minutes of building.
  const why = o.publish ? unpublishable() : null;
  if (why) stop(`Can't publish: ${why}`);
  show("node", "tools/licenses/licenses.ts", "--check");
  const who = o.rehearse ? "-" : identity();
  const build = buildNumber(new Date());
  console.log(`Perihelion ${version} (build ${build})${o.rehearse ? ": a rehearsal, nothing's signed or sent" : ""}`);
  const minimum = assemble(version, build);
  sign(APP, who);
  await checkLaunches(who);
  if (o.rehearse) return console.log(`Rehearsed: ${APP}`);
  makeDmg(who);
  if (o.notarize) notarize(o.notarize);
  run("/usr/bin/ditto", "-c", "-k", "--keepParent", APP, ZIP);
  if (o.install) install();
  if (o.publish) publish();
  else console.log(`\nIn ${OUT}: Perihelion.dmg to share${o.notarize ? "" : " (not notarized, so other Macs won't open it)"}, Perihelion.zip for updates.`);
  console.log(`It opens on Macs with Apple silicon and macOS ${minimum} or later.`);
}

main().catch((e) => {
  console.error(e instanceof Stop || e instanceof Error ? e.message : e);
  process.exit(1);
});
