// A language server's arguments and languages as one line of text each. Pure (pickers.test.ts).

/** `--stdio "my file"` → ["--stdio", "my file"], as a shell would. */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let word: string | null = null;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\]/.test(text[i + 1] ?? "")) word += text[++i];
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= "";
    } else if (/\s/.test(c)) {
      if (word !== null) out.push(word);
      word = null;
    } else word = (word ?? "") + c;
  }
  if (word !== null) out.push(word);
  return out;
}

export const joinArgs = (args: string[]) => args.map((a) => (a && !/[\s"'\\]/.test(a) ? a : `"${a.replace(/["\\]/g, "\\$&")}"`)).join(" ");

export const splitList = (text: string) => [...new Set(text.split(/[\s,]+/).filter(Boolean))];

/** What's wrong with a new server's name, if anything. */
export function nameProblem(name: string, taken: string[]): string | null {
  if (!name) return null;
  if (!/^[\w.-]+$/.test(name)) return "Use letters, digits, dots and dashes.";
  return taken.includes(name) ? "There's one called that already." : null;
}
