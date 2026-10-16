import { formatBytes, plural } from "./format.js";

export function describe(files) {
  const total = files.reduce((s, f) => s + f.size, 0);
  return `${plural(files.length, "file")}, ${formatBytes(total)}`;
}
