// Which expression the mouse is over, for showing its value while paused.
// Hovering `total` in `self.order.total` asks for `self.order.total`; hovering
// `order` asks for `self.order`: everything up to and including the hovered
// name, the way VS Code does it. Calls and indexing are left out on purpose:
// evaluating `items.pop()` to show a tooltip would change the program.

const CHAIN = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g;

/** Keywords that look like names but have no value worth showing. */
const SKIP = new Set([
  "def", "class", "return", "import", "from", "as", "if", "elif", "else", "for", "while", "in", "not", "and", "or", "is",
  "with", "try", "except", "finally", "raise", "pass", "break", "continue", "lambda", "yield", "async", "await", "global",
  "nonlocal", "del", "assert", "func", "package", "var", "const", "type", "struct", "interface", "go", "defer", "range",
  "switch", "case", "default", "select", "chan", "map",
]);

/** `col` is 0-based within `line`. Returns the expression and its span, or null. */
export function hoverExpression(line: string, col: number): { expr: string; from: number; to: number } | null {
  for (const m of line.matchAll(CHAIN)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (col < start || col > end) continue;
    // Cut the chain after the segment under the mouse.
    const nextDot = line.indexOf(".", col);
    const to = nextDot !== -1 && nextDot < end ? nextDot : end;
    const expr = line.slice(start, to);
    const last = expr.slice(expr.lastIndexOf(".") + 1);
    if (!last || SKIP.has(expr) || /^\d/.test(last)) return null;
    // Inside a string or after a comment marker: not code.
    const before = line.slice(0, start);
    if (/(^|\s)(#|\/\/)/.test(before) || (before.split(/(?<!\\)["']/).length - 1) % 2 === 1) return null;
    return { expr, from: start, to };
  }
  return null;
}
