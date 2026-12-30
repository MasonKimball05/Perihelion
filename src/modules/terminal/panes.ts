// Which terminals are side by side. Terminals in one group share the panel's
// width; choosing one shows its whole group. Pure: tested in panes.test.ts.

export interface Pane {
  key: number;
  group: number;
}

/** `list` with `pane` right after the one it's beside. */
export function addBeside<T extends Pane>(list: T[], pane: T, beside: number): T[] {
  const at = list.findIndex((p) => p.key === beside);
  return at < 0 ? [...list, pane] : [...list.slice(0, at + 1), { ...pane, group: list[at].group }, ...list.slice(at + 1)];
}

/** Which to show once `key` closes: one beside it if there is one, or else the last. */
export function afterClosing(list: Pane[], key: number, current: number | null): number | null {
  if (current !== key) return current;
  const at = list.findIndex((p) => p.key === key);
  const beside = [list[at - 1], list[at + 1]].find((p) => p && p.group === list[at].group);
  const rest = list.filter((p) => p.key !== key);
  return (beside ?? rest[rest.length - 1])?.key ?? null;
}

/** For saving: whether each is beside the one before it. */
export const besides = (list: Pane[]): boolean[] => list.map((p, i) => i > 0 && list[i - 1].group === p.group);

/** The other way round: group numbers from what was saved. */
export function groupsFrom(list: { beside?: boolean }[], newGroup: () => number): number[] {
  let group = 0;
  return list.map((t, i) => (group = i > 0 && t.beside ? group : newGroup()));
}
