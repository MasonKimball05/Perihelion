import { statSync } from "node:fs";

// How long ago a file changed, in whole days.
export function fileAgeDays(path) {
  return Math.floor((Date.now() - statSync(path).mtimeMs) / 86_400_000);
}

export function fileSize(path) {
  const n = statSync(path).size;
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}
