import { describe, expect, it } from "vitest";
import { tabsToClose } from "./tabMenu";

describe("the tab menu's Close items", () => {
  const order = ["a", "b", "c", "d"];
  const dirty = (id: string) => id === "c";
  it("closes the right tabs", () => {
    expect(tabsToClose(order, "b", "others", dirty)).toEqual(["a", "c", "d"]);
    expect(tabsToClose(order, "b", "right", dirty)).toEqual(["c", "d"]);
    expect(tabsToClose(order, "d", "right", dirty)).toEqual([]);
    expect(tabsToClose(order, "b", "left", dirty)).toEqual(["a"]);
    expect(tabsToClose(order, "a", "left", dirty)).toEqual([]);
    expect(tabsToClose(order, "b", "saved", dirty)).toEqual(["a", "b", "d"]);
    expect(tabsToClose(order, "b", "all", dirty)).toEqual(order);
    expect(tabsToClose(order, "zz", "right", dirty)).toEqual([]);
  });
});
