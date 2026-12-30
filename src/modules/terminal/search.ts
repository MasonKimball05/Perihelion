// Finds text in a terminal's output. Pure: it reads xterm's buffer through
// the few methods below, so the tests can use a made-up one. The bar is
// FindBar.tsx.

export interface Cell {
  getChars(): string;
  getWidth(): number;
}
export interface Row {
  isWrapped: boolean;
  length: number;
  getCell(x: number): Cell | undefined;
  translateToString(trimRight?: boolean): string;
}
export interface Rows {
  length: number;
  getLine(y: number): Row | undefined;
}

/** A match: the cell it starts at, and how many cells it covers (on over the row's end if it wraps). */
export interface Match {
  row: number;
  col: number;
  cells: number;
}

/** More than this isn't worth listing: the newest are kept. */
export const MOST = 1000;

/** Every match, oldest first. A long line wraps onto several rows, so rows are joined before looking. */
export function findInRows(rows: Rows, cols: number, query: string, matchCase: boolean): Match[] {
  if (!query) return [];
  const look = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), matchCase ? "g" : "gi");
  const out: Match[] = [];
  // From the newest line back, so stopping early keeps the newest.
  for (let last = rows.length - 1; last >= 0 && out.length < MOST; last--) {
    let first = last;
    while (first > 0 && rows.getLine(first)?.isWrapped) first--;
    let text = "";
    for (let y = first; y <= last; y++) text += rows.getLine(y)?.translateToString(y === last) ?? "";
    const found = [...text.matchAll(look)];
    if (found.length) {
      const at = cellOfEach(rows, cols, first, last);
      for (const m of found.reverse()) {
        const start = at[m.index];
        const end = at[m.index + m[0].length] ?? start + m[0].length;
        out.push({ row: first + Math.floor(start / cols), col: start % cols, cells: end - start });
      }
    }
    last = first;
  }
  return out.slice(0, MOST).reverse();
}

/** The cell each character of the joined rows is in: a Chinese character fills two, and an emoji can be several characters. */
function cellOfEach(rows: Rows, cols: number, first: number, last: number): number[] {
  const at: number[] = [];
  for (let y = first; y <= last; y++) {
    const row = rows.getLine(y)!;
    for (let x = 0; x < Math.min(cols, row.length); x++) {
      const cell = row.getCell(x)!;
      if (cell.getWidth() === 0) continue; // the second half of a wide one
      for (let i = 0; i < (cell.getChars().length || 1); i++) at.push((y - first) * cols + x);
    }
  }
  at.push((last - first + 1) * cols);
  return at;
}

/** A match's part on each row, for drawing it. */
export function pieces(m: Match, cols: number): Match[] {
  const out: Match[] = [];
  for (let { row, col, cells } = m; cells > 0; row++, col = 0) {
    const here = Math.min(cells, cols - col);
    out.push({ row, col, cells: here });
    cells -= here;
  }
  return out;
}
