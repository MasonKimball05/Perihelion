// Finds file references in a line of terminal output, so they can be clicked:
//   app/views.py:42          app/views.py:42:7        ./src/main.rs:3:14
//   File "/Users/me/app/views.py", line 42, in index    (Python tracebacks)
//   --> src/main.rs:2:18                                (rustc / cargo)
// Columns are 0-based positions in the line; `end` is exclusive.

export interface FileLink {
  text: string;
  start: number;
  end: number;
  path: string;
  line: number;
  col?: number;
}

const TRACEBACK = /File "([^"]+)", line (\d+)/g;
// A path with at least one letter-led extension, then :line and maybe :col.
// The lookbehind stops it matching the middle of a URL ("http://x.com:80").
const PATH_LINE = /(?<![\w/:.-])((?:\.{0,2}\/|~\/)?(?:[\w.@+-]+\/)*[\w@+-][\w.@+-]*\.[A-Za-z][\w]{0,7}):(\d+)(?::(\d+))?/g;

export function findFileLinks(line: string): FileLink[] {
  const out: FileLink[] = [];
  for (const m of line.matchAll(TRACEBACK)) {
    out.push({ text: m[0], start: m.index!, end: m.index! + m[0].length, path: m[1], line: Number(m[2]) });
  }
  for (const m of line.matchAll(PATH_LINE)) {
    const start = m.index!;
    // Skip anything already inside a traceback link.
    if (out.some((l) => start < l.end && start + m[0].length > l.start)) continue;
    out.push({
      text: m[0],
      start,
      end: start + m[0].length,
      path: m[1],
      line: Number(m[2]),
      col: m[3] ? Number(m[3]) : undefined,
    });
  }
  return out.sort((a, b) => a.start - b.start);
}
