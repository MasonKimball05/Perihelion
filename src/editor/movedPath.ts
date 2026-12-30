// Where a path is after a file or folder has moved (pure; see follow.ts).

/** `path` after `from` became `to`: the file itself, or anything inside the folder. Otherwise unchanged. */
export function movedPath(path: string, from: string, to: string): string {
  if (path === from) return to;
  return path.startsWith(from + "/") ? to + path.slice(from.length) : path;
}

/** Whether a file or folder can go into `dir`: not where it is already, and not inside itself. */
export function canMoveInto(path: string, dir: string): boolean {
  return dir !== path.slice(0, path.lastIndexOf("/")) && dir !== path && !dir.startsWith(path + "/");
}

/** "notes.txt" → "notes copy.txt", then "notes copy 2.txt". */
export function copyName(name: string, isDir: boolean, taken: ReadonlySet<string>): string {
  const dot = isDir ? -1 : name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  const base = stem.replace(/ copy( \d+)?$/, "");
  const used = new Set([...taken].map((t) => t.toLowerCase())); // "A copy" and "a copy" are one file on most Macs and on Windows
  for (let n = 1; ; n++) {
    const next = `${base} copy${n > 1 ? ` ${n}` : ""}${ext}`;
    if (!used.has(next.toLowerCase())) return next;
  }
}
