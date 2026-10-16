import { statSync } from "node:fs";

// How long ago a file changed, in whole days.
export function fileAgeDays(path) {
  return Math.floor((Date.now() - statSync(path).mtimeMs) / 86_400_000);
}
