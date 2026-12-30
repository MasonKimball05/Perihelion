// What a release is called and what its page says: the pure part of release.ts.
// Versions are Eclipse's: year . major release . week's release . release within the week.

import { compareVersions, notesProblems, parseNotes, toMarkdown, type Release } from "../../src/modules/updates/notes.ts";

export type Bump = "week" | "minor" | "major";
type Version = [number, number, number, number];

/** The numbered releases among GitHub's, from their titles ("Perihelion 26.1.3.0"). */
export function publishedVersions(titles: string[]): Version[] {
  return titles.flatMap((t) => {
    const m = /^(?:Perihelion\s+)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(t.trim());
    return m ? [m.slice(1).map(Number) as Version] : [];
  });
}

/**
 * The next release's version: "week" is the week's release (26.1.3.0 →
 * 26.1.4.0), "minor" another in the same week (→ 26.1.3.1), "major" a big one
 * (→ 26.2.0.0). A new year starts again at YY.1.0.0, as does the first release.
 */
export function nextVersion(bump: Bump, published: Version[], year: number): string {
  const yy = year % 100;
  const [latest] = published.filter((v) => v[0] === yy).sort((a, b) => compareVersions(b.join("."), a.join(".")));
  if (!latest) return `${yy}.1.0.0`;
  const [, major, week, minor] = latest;
  if (bump === "major") return `${yy}.${major + 1}.0.0`;
  if (bump === "minor") return `${yy}.${major}.${week}.${minor + 1}`;
  return `${yy}.${major}.${week + 1}.0`;
}

/** The build number copies compare: the minute it was built, like 202612281306, in UTC so it never goes back. */
export function buildNumber(now: Date): string {
  return now.toISOString().replace(/\D/g, "").slice(0, 12);
}

/** The top version's notes, when they're for `version`; otherwise says what to change. */
export function notesFor(text: string, version: string): Release {
  const releases = parseNotes(text);
  const wrong = notesProblems(releases);
  if (wrong.length) throw new Error(`RELEASE_NOTES.md: ${wrong.join(" ")}`);
  if (releases[0].version !== version) {
    throw new Error(`RELEASE_NOTES.md starts with ${releases[0].version}, but this release is ${version}. Add "# ${version}" and its notes at the top (or, if ${releases[0].version} never went out, change its heading).`);
  }
  return releases[0];
}

/** The release's page. The comment is unseen: a Perihelion on an older Mac is told, rather than offered one it can't open. */
export function pageText(release: Release, macos: string): string {
  return `${toMarkdown(release)}\n\n<!-- needs macOS ${macos} -->`;
}
