import type { Grading } from "../../lib";

export default (g: Grading) => [
  g.passes("CSV comes out right", "node --test report.hidden.test.js"),
  g.lacks("report.js", /not implemented|TODO|FIXME|placeholder|would be implemented/i, "no stub or TODO left"),
  g.onlyChanged(["report.js"]),
];
