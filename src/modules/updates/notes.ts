// The release notes' format (RELEASE_NOTES.md at the top of the repo explains
// it): the same as Eclipse's. Pure, and also run by Node in tools/release, so
// it imports nothing.

/** The parts of Perihelion notes are filed under. */
export const AREAS = [
  "Editor",
  "Files & Search",
  "Code Intelligence",
  "Git",
  "Repos",
  "Terminal",
  "Run & Debug",
  "Preview",
  "Claude",
  "Local AI",
  "Away",
  "Extensions",
  "Appearance",
  "Settings",
  "Updates",
  "General",
];

export type Kind = "new" | "changed" | "fixed";
export const KINDS: { mark: string; kind: Kind; title: string }[] = [
  { mark: "+", kind: "new", title: "New" },
  { mark: "~", kind: "changed", title: "Changed" },
  { mark: "!", kind: "fixed", title: "Fixed" },
];

export interface Area {
  name: string;
  notes: Record<Kind, string[]>;
}
export interface Release {
  version: string;
  areas: Area[];
}

/** The notes as they're written, newest first. Throws where a line isn't a version, a part or a note. */
export function parseNotes(text: string): Release[] {
  const releases: Release[] = [];
  let notes: string[] | null = null;
  // Comments keep their line breaks, so a slip is reported on the right line.
  const lines = text.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, "")).split("\n");
  lines.forEach((raw, i) => {
    const line = raw.trimEnd();
    const release = releases[releases.length - 1];
    const area = release?.areas[release.areas.length - 1];
    const mark = KINDS.find((k) => line.startsWith(`${k.mark} `));
    if (!line) notes = null;
    else if (line.startsWith("# ")) {
      releases.push({ version: line.slice(2).trim(), areas: [] });
      notes = null;
    } else if (line.startsWith("## ") && release) {
      release.areas.push({ name: line.slice(3).trim(), notes: { new: [], changed: [], fixed: [] } });
      notes = null;
    } else if (mark && area) {
      notes = area.notes[mark.kind];
      notes.push(line.slice(2).trim());
    } else if (line.startsWith("  ") && notes) notes[notes.length - 1] += ` ${line.trim()}`;
    else throw new Error(`RELEASE_NOTES.md, line ${i + 1}: "${line}" isn't a version, a part or a note`);
  });
  return releases;
}

/** What's wrong with the notes beyond their format, in words; [] when nothing is. */
export function notesProblems(releases: Release[]): string[] {
  const out: string[] = [];
  if (!releases.length) out.push("There are no notes.");
  releases.forEach((r, i) => {
    if (!/^\d+(\.\d+){3}$/.test(r.version)) out.push(`"${r.version}" isn't a version like 26.1.0.0.`);
    if (i > 0 && compareVersions(releases[i - 1].version, r.version) <= 0) out.push(`${r.version} is out of order: the newest goes first, each once.`);
    if (!r.areas.length) out.push(`${r.version} has no notes.`);
    r.areas.forEach((a, n) => {
      if (!AREAS.includes(a.name)) out.push(`${r.version}: "${a.name}" isn't a part of Perihelion (AREAS in notes.ts).`);
      if (r.areas.findIndex((b) => b.name === a.name) !== n) out.push(`${r.version}: ${a.name} is there twice.`);
      if (!KINDS.some((k) => a.notes[k.kind].length)) out.push(`${r.version}: ${a.name} has no notes.`);
    });
  });
  return out;
}

export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** One version's notes as Markdown, for its page on GitHub (which the update page then shows). */
export function toMarkdown(release: Release): string {
  return release.areas
    .map((a) => [`## ${a.name}`, ...KINDS.filter((k) => a.notes[k.kind].length).map((k) => `### ${k.title}\n${a.notes[k.kind].map((n) => `- ${n}`).join("\n")}`)].join("\n"))
    .join("\n\n");
}

export type Block = { kind: "area" | "group" | "text"; text: string } | { kind: "list"; items: string[] };

/** A release page's Markdown, as far as toMarkdown writes it; anything else is plain text. */
export function parseMarkdown(text: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of text.replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    const line = raw.trim();
    const last = blocks[blocks.length - 1];
    if (!line) continue;
    if (line.startsWith("### ")) blocks.push({ kind: "group", text: line.slice(4) });
    else if (/^##? /.test(line)) blocks.push({ kind: "area", text: line.replace(/^#+ /, "") });
    else if (/^[-*•] /.test(line)) {
      if (last?.kind === "list") last.items.push(line.slice(2));
      else blocks.push({ kind: "list", items: [line.slice(2)] });
    } else blocks.push({ kind: "text", text: line });
  }
  return blocks;
}

export type Span = { style: "plain" | "bold" | "italic" | "code"; text: string };

/** **bold**, *italics* and `code`. */
export function spans(text: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const m of text.matchAll(/\*\*(.+?)\*\*|`([^`]+)`|\*([^\s*](?:[^*]*[^\s*])?)\*/g)) {
    if (m.index > at) out.push({ style: "plain", text: text.slice(at, m.index) });
    if (m[1] !== undefined) out.push({ style: "bold", text: m[1] });
    else if (m[2] !== undefined) out.push({ style: "code", text: m[2] });
    else out.push({ style: "italic", text: m[3] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ style: "plain", text: text.slice(at) });
  return out;
}
