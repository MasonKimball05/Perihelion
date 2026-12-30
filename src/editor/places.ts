// The list behind Go Back and Go Forward (pure; navigation.ts feeds it).
// The current place moves along with the cursor; a jump starts a new one.

export interface Place {
  path: string;
  line: number;
  col: number;
}
export interface Places {
  list: Place[];
  /** Which one you're at; -1 when there are none. */
  at: number;
}

export const NO_PLACES: Places = { list: [], at: -1 };
const MOST = 100;
/** Moving fewer lines than this isn't a jump. */
const NEAR = 10;

export const near = (a: Place, b: Place) => a.path === b.path && Math.abs(a.line - b.line) < NEAR;

export function visit(p: Places, to: Place): Places {
  const now = p.list[p.at];
  if (now && near(now, to)) return { list: p.list.map((x, i) => (i === p.at ? to : x)), at: p.at };
  const list = [...p.list.slice(0, p.at + 1), to].slice(-MOST);
  return { list, at: list.length - 1 };
}

export const step = (p: Places, by: 1 | -1): Places | null => (p.list[p.at + by] ? { list: p.list, at: p.at + by } : null);

/** Takes out one that can't be visited any more, keeping your place. */
export function drop(p: Places, i: number): Places {
  return { list: p.list.filter((_, n) => n !== i), at: i <= p.at ? p.at - 1 : p.at };
}
