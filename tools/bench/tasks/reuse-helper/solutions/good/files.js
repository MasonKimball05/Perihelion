import { statSync } from "node:fs";
import { formatBytes } from "./format.js";

// How long ago a file changed, in whole days.
export function fileAgeDays(path) {
  return Math.floor((Date.now() - statSync(path).mtimeMs) / 86_400_000);
}

// A file's size as the app shows sizes ("1.5 KB").
export function fileSize(path) {
  return formatBytes(statSync(path).size);
}
