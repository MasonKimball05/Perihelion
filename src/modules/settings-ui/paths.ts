// Paths in the Settings screen: "~/…" for your home folder, and where the
// Choose… window opens. Pure, so paths.test.ts can check it.

const slashes = (p: string) => p.replace(/\\/g, "/");

/** "/Users/me/code" → "~/code", which still works if the file moves to another computer. */
export function withTilde(path: string, home: string): string {
  const h = slashes(home).replace(/\/+$/, "");
  if (!h) return path;
  return path === h ? "~" : path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path;
}

/** "~/code" → "/Users/me/code". */
export function withoutTilde(path: string, home: string): string {
  const p = path.trim();
  return p === "~" || /^~[\\/]/.test(p) ? slashes(home).replace(/\/+$/, "") + slashes(p.slice(1)) : p;
}

/** The whole path a setting names, or null for a bare name ("claude"), which is found on PATH. */
export function fullPath(value: string, home: string): string | null {
  const p = withoutTilde(value, home);
  return /^(\/|[A-Za-z]:[\\/])/.test(p) ? p : null;
}
