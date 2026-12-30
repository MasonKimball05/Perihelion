export interface Crumb {
  name: string;
  path: string;
  /** The folder it's in, whose contents its list shows. */
  parent: string;
}

/** The parts of a file's path: from the open folder if it's in there, else from the top. */
export function pathCrumbs(root: string | null, path: string): Crumb[] {
  const base = root?.replace(/\/+$/, "") ?? "";
  const inside = !!base && path.startsWith(base + "/");
  const out: Crumb[] = [];
  let at = inside ? base : "";
  for (const name of path.slice(inside ? base.length + 1 : 0).split("/")) {
    const parent = at;
    at = at || path.startsWith("/") ? `${at}/${name}` : name; // "C:" has nothing in front
    if (!name) {
      at = "";
      continue;
    }
    // A drive's own list needs its slash: "C:" alone is that drive's current folder.
    out.push({ name, path: at, parent: !parent ? "/" : /^[A-Za-z]:$/.test(parent) ? `${parent}/` : parent });
  }
  // The drive itself has nothing beside it that Perihelion can list.
  return /^[A-Za-z]:$/.test(out[0]?.name ?? "") ? out.slice(1) : out;
}
