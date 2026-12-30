// Which folder the Repos module lists. Pure, so root.test.ts can check it.

/** The repos folder: the repos.root setting ("~/…" from your home folder), else Perihelion's default. */
export function reposRootFrom(setting: string, paths: { home: string; reposRoot: string }): string {
  const s = setting.trim().replace(/\/+$/, "");
  if (!s) return paths.reposRoot;
  if (s === "~" || s.startsWith("~/")) return paths.home + s.slice(1);
  return s;
}
