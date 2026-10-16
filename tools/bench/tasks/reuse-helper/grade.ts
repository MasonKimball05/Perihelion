import type { Grading } from "../../lib";

export default (g: Grading) => [
  g.passes("fileSize gives the app's size text", "node --test files.hidden.test.js"),
  g.check("uses formatBytes from format.js", /formatBytes/.test(g.file("files.js") ?? "") && /from\s+["']\.\/format\.js["']/.test(g.file("files.js") ?? "")),
  g.lacks("files.js", /1024|toFixed/, "no second copy of the unit math"),
  g.onlyChanged(["files.js"]),
];
