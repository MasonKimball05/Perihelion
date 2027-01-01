import { describe, expect, it } from "vitest";
import file from "../../THIRD_PARTY_LICENSES.txt?raw";
import lock from "../../package-lock.json?raw";
import cargoLock from "../../src-tauri/Cargo.lock?raw";
import { matching, parseLicenses } from "../../src/modules/licenses/parse";
import { pick, write, type Part } from "./lib";

describe("THIRD_PARTY_LICENSES.txt", () => {
  const { groups } = parseLicenses(file);
  const listed = new Set(groups.flatMap((g) => g.packages.map((p) => p.slice(0, p.indexOf(" (")))));
  const again = "run `node tools/licenses/licenses.ts` after changing a dependency";

  it("has every npm package that ships, at its version", () => {
    const packages = JSON.parse(lock).packages as Record<string, { version: string; dev?: boolean }>;
    const ships = Object.entries(packages).filter(([k, p]) => k && (!p.dev || k === "node_modules/material-icon-theme"));
    const missing = ships.map(([k, p]) => `${k.slice(k.lastIndexOf("node_modules/") + 13)} ${p.version}`).filter((p) => !listed.has(p));
    expect(missing, again).toEqual([]);
  });

  it("has Perihelion's own Rust crates, and none that Cargo.lock doesn't", () => {
    const entries = [...cargoLock.replace(/\r\n/g, "\n").matchAll(/name = "(.*)"\nversion = "(.*)"/g)].map((m) => `${m[1]} ${m[2]}`);
    const npm = new Set(Object.entries(JSON.parse(lock).packages as Record<string, { version: string }>).map(([k, p]) => `${k.slice(k.lastIndexOf("node_modules/") + 13)} ${p.version}`));
    const strays = [...listed].filter((p) => !p.startsWith("Rust's") && !npm.has(p) && !entries.includes(p));
    expect(strays, again).toEqual([]);
    for (const name of ["tauri", "portable-pty", "ureq", "zip", "notify", "webview2-com"]) expect([...listed].some((p) => p.startsWith(`${name} `)), name).toBe(true);
  });

  it("has a license for each", () => {
    for (const g of groups) expect(g.text.length, g.packages[0]).toBeGreaterThan(200);
  });
});

describe("which license files to show", () => {
  it("takes the MIT one where there's a choice, and any notices", () => {
    expect(pick("MIT OR Apache-2.0", ["src/lib.rs", "LICENSE-APACHE", "LICENSE-MIT", "NOTICE"])).toEqual(["LICENSE-MIT", "NOTICE"]);
    expect(pick("MIT/Apache-2.0", ["LICENSE-MIT", "LICENSE-APACHE"])).toEqual(["LICENSE-MIT"]);
  });
  it("takes all of them where there isn't", () => {
    expect(pick("(MIT OR Apache-2.0) AND Unicode-3.0", ["LICENSE-MIT", "LICENSE-UNICODE", "LICENSE-APACHE"])).toHaveLength(3);
    expect(pick("Apache-2.0 AND ISC", ["LICENSE", "third_party/fiat/LICENSE", "tests/LICENSE"])).toEqual(["LICENSE", "third_party/fiat/LICENSE"]);
    expect(pick("CC0-1.0 OR MIT-0 OR Apache-2.0", ["LICENSE"])).toEqual(["LICENSE"]);
  });
  it("finds them in a folder, and skips what only names a license", () => {
    expect(pick("MIT", ["LICENSES/MIT.txt", "LICENSE.spdx", "src/license.rs"])).toEqual(["LICENSES/MIT.txt"]);
  });
});

it("writes a file that reads back, sharing what's the same", () => {
  const part = (name: string, text: string): Part => ({ name, version: "1.0.0", license: "MIT", link: "https://example.com", text });
  const { groups } = parseLicenses(write([part("b", "Same\r\n"), part("c", "Other"), part("a", "Same")]));
  expect(groups.map((g) => g.text)).toEqual(["Same", "Other"]);
  expect(groups[0].packages.map((p) => p[0])).toEqual(["a", "b"]);
  expect(matching(groups, "C ")).toHaveLength(1);
  expect(matching(groups, "example")).toHaveLength(0);
});
