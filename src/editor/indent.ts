// What a file's indentation says about its structure, for indent guides and
// sticky scroll. It works in any language, with or without a language server.
// Pure (indent.test.ts).

/** How far a line is indented, in columns; -1 for a blank line. */
export function columnsOf(text: string, tabSize: number): number {
  let n = 0;
  for (const ch of text) {
    if (ch === " ") n++;
    else if (ch === "\t") n += tabSize - (n % tabSize);
    else return n;
  }
  return -1;
}

/** The step this file indents by: the commonest increase from one line to the next, else `fallback`. */
export function indentStep(lineAt: (n: number) => string, count: number, tabSize: number, fallback: number): number {
  const seen = new Map<number, number>();
  let before = 0;
  for (let n = 1; n <= Math.min(count, 500); n++) {
    const c = columnsOf(lineAt(n), tabSize);
    if (c < 0) continue;
    const step = c - before;
    if (step >= 2 && step <= 8) seen.set(step, (seen.get(step) ?? 0) + 1);
    before = c;
  }
  // A tie goes to the smaller step: 8 is usually two of 4.
  const best = [...seen].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  return best ? best[0] : fallback;
}

/** How far to look past blank lines for a neighbour. */
const FAR = 200;

/** Columns the guides on a line cover. A blank line carries on what's around it, so guides don't break. */
export function guideColumns(lineAt: (n: number) => string, count: number, n: number, tabSize: number): number {
  const own = columnsOf(lineAt(n), tabSize);
  if (own >= 0) return own;
  const near = (dir: 1 | -1) => {
    for (let i = n + dir; i >= 1 && i <= count && Math.abs(i - n) < FAR; i += dir) {
      const c = columnsOf(lineAt(i), tabSize);
      if (c >= 0) return c;
    }
    return 0;
  };
  return Math.min(near(-1), near(1));
}

/** Lines that don't open anything, however they're indented: comments, and preprocessor lines. */
const COMMENT = /^\s*(\/\/|\/\*|--|<!--)/;
/** "# note", "* note" or a decorator; but "#menu {", "* {" and "@media … {" in CSS do open something. */
const MAYBE_COMMENT = /^\s*(#(?!\[)|\*|@\w)(?!.*\{\s*$)/;
const opensNothing = (text: string) => COMMENT.test(text) || MAYBE_COMMENT.test(text);
/** Ends something opened above: ")", "} else {", ") -> int:". */
const CLOSER = /^\s*[)\]}]/;
/** Belongs to a line above at the same indent: a closer, or a "{" (or a tag's ">") on a line of its own. */
const CONTINUES = /^\s*([)\]}]|(\/?>|[{(\[])\s*$)/;
const DECLARES = /^\s*(?:export |default |public |private |protected |internal |static |async |pub |override |open |final |abstract )*(?:class|def|fn|func|function|fun|struct|enum|interface|trait|impl|type|sub|if|for|while|switch|match|with|CREATE|create)\b/;
const BLOCK_WORDS = /^\s*(?:else|try|begin|do|loop|finally|ensure|rescue|then|repeat)\s*$/;

/** Whether a line says enough to be worth pinning: not "return (", "Promise.all(", "api" or, in JSX, "<div>". */
export function worthPinning(text: string, markup = false): boolean {
  if (/^\s*</.test(text)) return markup;
  if (/^\s*return\b/.test(text)) return false;
  if (DECLARES.test(text) || BLOCK_WORDS.test(text)) return true;
  return !/[([]\s*$/.test(text) && !/^\s*[\w$.]+\s*$/.test(text);
}
const MOST_UP = 5000;

/** Whether line `n` is where what `opener` opened ends: "}" or ") {", not one line of its inside. */
export function closes(lineAt: (n: number) => string, opener: number, n: number, tabSize: number): boolean {
  return CLOSER.test(lineAt(n)) && columnsOf(lineAt(n), tabSize) === columnsOf(lineAt(opener), tabSize);
}

/** The lines that `n` is inside of, outermost first: each one less indented than the next. `markup`: tags count (HTML, not JSX). */
export function scopeLines(lineAt: (n: number) => string, count: number, n: number, tabSize: number, markup = false): number[] {
  let at = n;
  while (at <= count && columnsOf(lineAt(at), tabSize) < 0) at++; // a blank line goes with what follows
  if (at > count) return [];
  const out: number[] = [];
  let limit = columnsOf(lineAt(at), tabSize);
  // A line starting with a closer belongs to the line that opened it, at the same indent.
  let same = CONTINUES.test(lineAt(at));
  for (let i = at - 1; i >= 1 && at - i < MOST_UP && (limit > 0 || same); i--) {
    const text = lineAt(i);
    const c = columnsOf(text, tabSize);
    if (c < 0 || (same ? c > limit : c >= limit) || opensNothing(text)) continue;
    limit = c;
    same = CONTINUES.test(text);
    if (!same && i < n && worthPinning(text, markup)) out.unshift(i);
  }
  return out;
}

/** How a file is already indented, or null when too little of it is. */
export function ownIndent(lineAt: (n: number) => string, count: number, tabSize: number): { insertSpaces: boolean; tabSize?: number } | null {
  let tabs = 0;
  let spaces = 0;
  for (let n = 1; n <= Math.min(count, 500); n++) {
    const text = lineAt(n);
    if (text[0] === "\t") tabs++;
    else if (/^ {2,}[^ *]/.test(text)) spaces++; // (" * …" is the middle of a comment)
  }
  if (tabs > spaces) return { insertSpaces: false };
  const step = spaces ? indentStep(lineAt, count, tabSize, 0) : 0;
  return step ? { insertSpaces: true, tabSize: step } : null;
}
