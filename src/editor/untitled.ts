// New files that haven't been saved anywhere yet. Each is an ordinary file tab
// whose path isn't a real one: "untitled:k3x9/Untitled-1". The part in the
// middle keeps two windows' files apart, as their crash backups go by path.

const SCHEME = "untitled:";

export const isUntitled = (path: string | null | undefined): path is string => !!path?.startsWith(SCHEME);

/** The next free name, given the paths that are open. */
export function untitledPath(open: string[], key: string): string {
  const used = new Set(open.filter(isUntitled).map((p) => p.slice(p.lastIndexOf("-") + 1)));
  let n = 1;
  while (used.has(String(n))) n++;
  return `${SCHEME}${key}/Untitled-${n}`;
}

/** The file a tab shows, or null: it isn't a file, or it hasn't been saved anywhere yet. */
export const pathOnDisk = (t: { kind: string; path?: string } | null | undefined): string | null => (t?.kind === "file" && t.path && !isUntitled(t.path) ? t.path : null);
