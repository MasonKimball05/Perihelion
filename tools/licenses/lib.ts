// The licenses of what ships inside Perihelion: which file of a package's to
// show, and the layout of THIRD_PARTY_LICENSES.txt. licenses.ts collects them.

export interface Part {
  name: string;
  version: string;
  /** As the package says it, like "MIT OR Apache-2.0". */
  license: string;
  link: string;
  text: string;
}

export const SECTION = "=".repeat(80);
export const TEXT = "-".repeat(80);

const INTRO = `Perihelion includes the software, fonts and pictures below. Each one's license
comes after its name. Where there was a choice of licenses, it's the one
Perihelion uses them under. The source of each is at its link.

Made by \`node tools/licenses/licenses.ts\`: run it again after changing a dependency.`;

const LICENSE_FILE = /^(licen[sc]e|copying|copyright|notice|unlicense|third[-_]party)/i;
/** Code that isn't in the app, such as a package's tests. */
const ELSEWHERE = /(^|\/)(node_modules|tests?|testdata|examples?|benches|fuzz)\//i;
/** The ones that say only who or which, not the terms. */
const NOT_TERMS = /\.(spdx|json|toml|rs|js|ts|html)$/i;

/**
 * Which of a package's files to show, given their paths in it (a license can be
 * in a folder, beside code from somewhere else). One that can be used under the MIT license
 * is, so that file is enough, with any notices. Otherwise all of them.
 */
export function pick(license: string, files: string[]): string[] {
  const name = (f: string) => f.slice(f.lastIndexOf("/") + 1);
  const found = files.filter((f) => (LICENSE_FILE.test(name(f)) || /(^|\/)licen[sc]es?\//i.test(f)) && !NOT_TERMS.test(f) && !ELSEWHERE.test(f)).sort();
  const choice = !/\bAND\b/i.test(license) && /\bMIT\b(?!-)/.test(license) && /\bOR\b|\//i.test(license);
  const mit = found.filter((f) => /mit/i.test(name(f)));
  if (!choice || mit.length === 0) return found;
  return [...mit, ...found.filter((f) => /^(notice|third)/i.test(name(f)))];
}

export const mitText = (holders: string) => `MIT License

Copyright (c) ${holders}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const byName = (a: Part, b: Part) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1);
const tidy = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/^\n+|\n+$/g, "");

/** The whole file. Parts with word-for-word the same license share one copy of it. */
export function write(parts: Part[]): string {
  const groups = new Map<string, Part[]>();
  for (const p of [...parts].sort(byName)) {
    const text = tidy(p.text);
    groups.set(text, [...(groups.get(text) ?? []), p]);
  }
  const sections = [...groups].map(([text, of]) => {
    const names = of.map((p) => `${p.name} ${p.version} (${p.license})${p.link ? ` ${p.link}` : ""}`);
    return `${names.join("\n")}\n${TEXT}\n${text}`;
  });
  return `${[INTRO, ...sections].join(`\n${SECTION}\n`)}\n`;
}
