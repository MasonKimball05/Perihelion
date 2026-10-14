// Fuzzy matching for Cmd+P and the command palette: "fedit" finds
// "src/editor/FileEditor.tsx". The query's letters must appear in order;
// the score rewards the things that make a match feel "right":
//   - letters right after each other ("edit" inside "FileEditor")
//   - letters at the start of a word or path segment (F|ile E|ditor)
//   - matches in the file name rather than the folders
//   - shorter candidates, all else equal

export interface Match {
  score: number;
  /** Indices of the matched characters, for highlighting. */
  indices: number[];
}

function isBoundary(s: string, i: number): boolean {
  if (i === 0) return true;
  const prev = s[i - 1];
  const c = s[i];
  return prev === "/" || prev === "_" || prev === "-" || prev === "." || prev === " " || (prev === prev.toLowerCase() && c !== c.toLowerCase());
}

export function fuzzyMatch(query: string, candidate: string): Match | null {
  if (!query) return { score: 0, indices: [] };
  const q = query.toLowerCase().replace(/\s+/g, "");
  const c = candidate.toLowerCase();
  const nameStart = candidate.lastIndexOf("/") + 1;

  // Greedy left-to-right scan, but prefer a boundary occurrence of each
  // letter when one exists before the next fallback match. Good enough for
  // file lists and much simpler than full dynamic programming.
  const indices: number[] = [];
  let from = 0;
  for (const ch of q) {
    let pick = -1;
    for (let i = from; i < c.length; i++) {
      if (c[i] !== ch) continue;
      if (pick === -1) pick = i;
      if (isBoundary(candidate, i) || (indices.length && i === indices[indices.length - 1] + 1)) {
        pick = i;
        break;
      }
    }
    if (pick === -1) return null;
    indices.push(pick);
    from = pick + 1;
  }

  let score = 0;
  indices.forEach((idx, k) => {
    score += 1;
    if (k > 0 && idx === indices[k - 1] + 1) score += 5;
    if (isBoundary(candidate, idx)) score += 4;
    if (idx >= nameStart) score += 2;
  });
  if (c.slice(nameStart).startsWith(q)) score += 10;
  score -= candidate.length * 0.05;
  return { score, indices };
}

export function fuzzyFilter<T>(query: string, items: T[], key: (t: T) => string, limit = 200): { item: T; match: Match }[] {
  const out: { item: T; match: Match }[] = [];
  for (const item of items) {
    const match = fuzzyMatch(query, key(item));
    if (match) out.push({ item, match });
  }
  out.sort((a, b) => b.match.score - a.match.score);
  return out.slice(0, limit);
}
