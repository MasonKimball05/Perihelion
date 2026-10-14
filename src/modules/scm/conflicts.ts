// Merge conflicts in a file, and resolving them.
//
// When a merge or rebase can't combine two edits, git writes both into the
// file between markers:
//
//   <<<<<<< HEAD                 ← "current": your branch (or, mid-rebase, the branch you're rebasing onto)
//   our version
//   ||||||| base                 ← optional (diff3 style): what it was before either side
//   original
//   =======
//   their version
//   >>>>>>> feature              ← "incoming": what's being merged in
//
// parseConflicts finds the blocks; resolve() replaces one with the chosen side.

export interface Conflict {
  /** Character offsets: `from` is the start of the <<<<<<< line, `to` the end of the >>>>>>> line (including its newline). */
  from: number;
  to: number;
  currentLabel: string;
  incomingLabel: string;
  current: string;
  incoming: string;
  base: string | null;
  /** Offsets of the three-or-four marker lines (start of each line), for highlighting. */
  markers: { start: number; base: number | null; sep: number; end: number };
}

export type Choice = "current" | "incoming" | "both" | "base";

export function parseConflicts(text: string): Conflict[] {
  const out: Conflict[] = [];
  const lines = text.split("\n");
  let offset = 0;
  const starts: number[] = [];
  for (const l of lines) {
    starts.push(offset);
    offset += l.length + 1;
  }
  const lineEnd = (i: number) => Math.min(starts[i] + lines[i].length + 1, text.length);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("<<<<<<<")) continue;
    let base = -1;
    let sep = -1;
    let end = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.startsWith("<<<<<<<")) break; // a new block before this one closed: malformed
      if (l.startsWith("|||||||") && sep < 0 && base < 0) base = j;
      else if (l.startsWith("=======") && sep < 0) sep = j;
      else if (l.startsWith(">>>>>>>") && sep >= 0) {
        end = j;
        break;
      }
    }
    if (sep < 0 || end < 0) continue;
    const body = (a: number, b: number) => (b > a ? text.slice(starts[a], starts[b]) : "");
    out.push({
      from: starts[i],
      to: lineEnd(end),
      currentLabel: lines[i].slice(7).trim(),
      incomingLabel: lines[end].slice(7).trim(),
      current: body(i + 1, base >= 0 ? base : sep),
      base: base >= 0 ? body(base + 1, sep) : null,
      incoming: body(sep + 1, end),
      markers: { start: starts[i], base: base >= 0 ? starts[base] : null, sep: starts[sep], end: starts[end] },
    });
    i = end;
  }
  return out;
}

/** The text that replaces a conflict block for a choice. */
export function resolution(c: Conflict, choice: Choice): string {
  switch (choice) {
    case "current":
      return c.current;
    case "incoming":
      return c.incoming;
    case "both":
      return c.current + c.incoming;
    case "base":
      return c.base ?? "";
  }
}

/** Resolves every conflict in a file the same way (e.g. "accept all incoming"). */
export function resolveAll(text: string, choice: Choice): string {
  let out = "";
  let at = 0;
  for (const c of parseConflicts(text)) {
    out += text.slice(at, c.from) + resolution(c, choice);
    at = c.to;
  }
  return out + text.slice(at);
}

// ---------------- saying what each side is ----------------

export interface CommitInfo {
  sha: string;
  subject: string;
  author: string;
  date: number;
}
export interface ConflictSides {
  kind: "merge" | "rebase" | "cherry-pick" | "revert" | "none";
  current: { branch: string | null; commit: CommitInfo | null };
  incoming: { branch: string | null; commit: CommitInfo | null };
}

export interface SideText {
  /** The header, e.g. "Your branch: main". */
  title: string;
  /** One line explaining it, for the tooltip. */
  explain: string;
  /** The "Keep …" button. */
  keep: string;
}

/**
 * Plain-language names for the two halves of a conflict. git calls them
 * "ours/HEAD" and "theirs", which flip meaning in a rebase; this says what
 * they actually are for the operation in progress.
 */
export function describeSides(sides: ConflictSides | null, labels: { current: string; incoming: string }): { current: SideText; incoming: SideText } {
  const kind = sides?.kind ?? "none";
  const cur = sides?.current.branch;
  const inc = sides?.incoming.branch;
  switch (kind) {
    case "merge":
      return {
        current: { title: `Your branch${cur ? `: ${cur}` : ""}`, explain: "What your branch has now.", keep: `Keep ${cur ?? "yours"}` },
        incoming: {
          title: `Incoming from ${inc ?? "the other branch"}`,
          explain: `What ${inc ?? "the branch you're merging"} changed it to.`,
          keep: `Keep ${inc ?? "incoming"}`,
        },
      };
    case "rebase":
      return {
        current: {
          title: `Already on ${cur ?? "the base branch"}`,
          explain: `In a rebase, git starts from ${cur ?? "the branch you're rebasing onto"} and replays your commits on top. This is what's already there.`,
          keep: `Keep ${cur ? `${cur}'s version` : "the base"}`,
        },
        incoming: {
          title: `Your change being replayed${inc ? ` (${inc})` : ""}`,
          explain: "The commit of yours that git is re-applying right now.",
          keep: "Keep your change",
        },
      };
    case "cherry-pick":
      return {
        current: { title: `Your branch${cur ? `: ${cur}` : ""}`, explain: "What your branch has now.", keep: `Keep ${cur ?? "yours"}` },
        incoming: { title: "The commit you're cherry-picking", explain: "What that commit changed it to.", keep: "Keep the cherry-pick" },
      };
    case "revert":
      return {
        current: { title: `Your branch${cur ? `: ${cur}` : ""}`, explain: "What your branch has now.", keep: `Keep ${cur ?? "yours"}` },
        incoming: { title: "The revert", explain: "The code as it was before the commit you're reverting.", keep: "Keep the revert" },
      };
    default: {
      // No merge or rebase in progress: usually `git stash pop`, which labels
      // the halves "Updated upstream" and "Stashed changes".
      const stash = /stash/i.test(labels.incoming);
      return {
        current: {
          title: stash ? "Your working copy" : `Current${labels.current ? ` (${labels.current})` : ""}`,
          explain: stash ? "The file as it was before you applied the stash." : "The first half of the conflict.",
          keep: stash ? "Keep working copy" : "Keep current",
        },
        incoming: {
          title: stash ? "From your stash" : `Incoming${labels.incoming ? ` (${labels.incoming})` : ""}`,
          explain: stash ? "The stashed version you're bringing back." : "The second half of the conflict.",
          keep: stash ? "Keep stash" : "Keep incoming",
        },
      };
    }
  }
}
