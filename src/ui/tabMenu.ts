// Which tabs the tab menu's "Close …" items close (pure; tabMenu.test.ts).
// `order` is the group's tabs left to right. Pinned ones stay.

export type CloseWhich = "others" | "right" | "left" | "saved" | "all";

export function tabsToClose(order: string[], id: string, which: CloseWhich, isDirty: (id: string) => boolean, isPinned: (id: string) => boolean = () => false): string[] {
  return inTheWay(order, id, which, isDirty).filter((t) => !isPinned(t));
}

function inTheWay(order: string[], id: string, which: CloseWhich, isDirty: (id: string) => boolean): string[] {
  const at = order.indexOf(id);
  switch (which) {
    case "others":
      return order.filter((t) => t !== id);
    case "right":
      return at < 0 ? [] : order.slice(at + 1);
    case "left":
      return at <= 0 ? [] : order.slice(0, at);
    case "saved":
      return order.filter((t) => !isDirty(t));
    case "all":
      return [...order];
  }
}
