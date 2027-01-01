// Reads THIRD_PARTY_LICENSES.txt (tools/licenses/lib.ts writes it): sections
// between lines of =, each with its packages, a line of -, and their license.

export interface Group {
  /** Like "serde 1.0.2 (MIT OR Apache-2.0) https://…" */
  packages: string[];
  text: string;
}
export interface Licenses {
  groups: Group[];
}

const SECTION = `\n${"=".repeat(80)}\n`;
const TEXT = `\n${"-".repeat(80)}\n`;

export function parseLicenses(file: string): Licenses {
  const [, ...sections] = file.replace(/\r\n/g, "\n").split(SECTION);
  return {
    groups: sections.map((s) => {
      const at = s.indexOf(TEXT);
      return { packages: s.slice(0, at).split("\n"), text: s.slice(at + TEXT.length).trimEnd() };
    }),
  };
}

/** The groups with a package whose name has `query` in it. */
export function matching(groups: Group[], query: string): Group[] {
  const q = query.trim().toLowerCase();
  return q ? groups.filter((g) => g.packages.some((p) => p.replace(/ https?:\/\/\S+$/, "").toLowerCase().includes(q))) : groups;
}
