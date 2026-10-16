import type { Grading } from "../../lib";

export default (g: Grading) => [
  g.passes("--json prints the summary, plain output unchanged", "{python} check_json.py"),
  g.lacks("cli.py", /def summary_dict/, "uses summary_dict, doesn't rewrite it"),
  g.onlyChanged(["cli.py"]),
];
