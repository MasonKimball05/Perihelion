import { expect, it } from "vitest";
import { findInRows, MOST, pieces, type Rows } from "./search";

/** A buffer `cols` wide with these lines in it, wrapped as a terminal does. */
function screen(cols: number, lines: string[]): Rows {
  const rows: { wrapped: boolean; cells: { chars: string; width: number }[] }[] = [];
  for (const line of lines) {
    const cells = [...line].flatMap((segment) =>
      /\p{Script=Han}|\p{Extended_Pictographic}/u.test(segment) ? [{ chars: segment, width: 2 }, { chars: "", width: 0 }] : [{ chars: segment, width: 1 }],
    );
    do rows.push({ wrapped: rows.length > 0 && cells.length > 0 && started, cells: cells.splice(0, cols) });
    while ((started = cells.length > 0));
  }
  return {
    length: rows.length,
    getLine: (y) =>
      rows[y] && {
        isWrapped: rows[y].wrapped,
        length: cols,
        getCell: (x) => ({ getChars: () => rows[y].cells[x]?.chars ?? "", getWidth: () => rows[y].cells[x]?.width ?? 1 }),
        translateToString: (trim) => {
          const text = Array.from({ length: cols }, (_, x) => rows[y].cells[x] ?? { chars: "", width: 1 }).map((c) => (c.width ? c.chars || " " : "")).join("");
          return trim ? text.trimEnd() : text;
        },
      },
  };
}
let started = false;

it("finds text in the output, oldest first, whatever its case unless asked", () => {
  const s = screen(20, ["Error: a", "fine", "an error, error"]);
  expect(findInRows(s, 20, "error", false)).toEqual([{ row: 0, col: 0, cells: 5 }, { row: 2, col: 3, cells: 5 }, { row: 2, col: 10, cells: 5 }]);
  expect(findInRows(s, 20, "Error", true)).toEqual([{ row: 0, col: 0, cells: 5 }]);
  expect(findInRows(s, 20, "", false)).toEqual([]);
  expect(findInRows(screen(20, ["a.b", "axb"]), 20, "a.b", false)).toHaveLength(1);
});

it("finds text that wraps, and draws it on both rows", () => {
  const [m, ...rest] = findInRows(screen(8, ["x", "src/main.rs:12"]), 8, "main.rs", false);
  expect([m, rest]).toEqual([{ row: 1, col: 4, cells: 7 }, []]);
  expect(pieces(m, 8)).toEqual([{ row: 1, col: 4, cells: 4 }, { row: 2, col: 0, cells: 3 }]);
});

it("counts cells, not characters", () => {
  expect(findInRows(screen(20, ["文件 ok 文件"]), 20, "文件", false)).toEqual([{ row: 0, col: 0, cells: 4 }, { row: 0, col: 8, cells: 4 }]);
  expect(findInRows(screen(20, ["👍 done"]), 20, "done", false)).toEqual([{ row: 0, col: 3, cells: 4 }]);
});

it("keeps the newest when there are too many", () => {
  const all = findInRows(screen(5, Array.from({ length: MOST + 5 }, () => "x")), 5, "x", false);
  expect([all.length, all[0].row]).toEqual([MOST, 5]);
});
