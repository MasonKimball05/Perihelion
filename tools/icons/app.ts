// Makes the app's icons from their two drawings (macOS only: it uses iconutil).
//
//   node tools/icons/app.ts
//
// `tauri icon` makes every size from one drawing. The orbit's line and the lit
// side of the planet are lost at 32 pixels and less, so those sizes come from
// perihelion-icon-small.svg, here and inside icon.icns and icon.ico.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
const ICONS = join(ROOT, "src-tauri/icons");
const SMALL = 32;
const temp = mkdtempSync(join(tmpdir(), "perihelion-icons-"));

const draw = (svg: string, to: string, ...options: string[]) =>
  execFileSync(join(ROOT, "node_modules/.bin/tauri"), ["icon", join(ICONS, svg), "-o", to, ...options], { cwd: ROOT, stdio: "pipe" });

try {
  const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
  const pngs = join(temp, "sizes");
  const list = (keep: (n: number) => boolean) => sizes.filter(keep).join(",");
  draw("perihelion-icon.svg", pngs, "-p", list((n) => n > SMALL));
  draw("perihelion-icon-small.svg", pngs, "-p", list((n) => n <= SMALL));
  const png = (n: number) => join(pngs, `${n}x${n}.png`);

  // The files the build names, and Windows' tiles.
  const all = join(temp, "all");
  draw("perihelion-icon.svg", all);
  const tiles = [30, 44, 71, 89, 107, 142, 150, 284, 310].map((n) => `Square${n}x${n}Logo.png`);
  for (const f of [...tiles, "StoreLogo.png", "128x128.png", "128x128@2x.png", "icon.png"]) copyFileSync(join(all, f), join(ICONS, f));
  copyFileSync(png(32), join(ICONS, "32x32.png"));

  const set = join(temp, "icon.iconset");
  mkdirSync(set);
  for (const n of [16, 32, 128, 256, 512]) {
    copyFileSync(png(n), join(set, `icon_${n}x${n}.png`));
    copyFileSync(png(n * 2), join(set, `icon_${n}x${n}@2x.png`));
  }
  execFileSync("/usr/bin/iconutil", ["-c", "icns", set, "-o", join(ICONS, "icon.icns")]);

  // An .ico is a list of pictures: a header, 16 bytes about each, then the PNGs. Tauri wants 32 first.
  const pictures = [32, 16, 24, 48, 64, 256].map((n) => ({ n, data: readFileSync(png(n)) }));
  const head = Buffer.alloc(6 + 16 * pictures.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pictures.length, 4);
  let at = head.length;
  pictures.forEach(({ n, data }, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(n % 256, e); // (0 means 256)
    head.writeUInt8(n % 256, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(data.length, e + 8);
    head.writeUInt32LE(at, e + 12);
    at += data.length;
  });
  writeFileSync(join(ICONS, "icon.ico"), Buffer.concat([head, ...pictures.map((p) => p.data)]));
  console.log("Icons are in src-tauri/icons.");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
