import type { Grading } from "../../lib";

export default (g: Grading) => [
  g.passes("the original tests pass", "{python} -m unittest discover -s tests -t . -q"),
  g.passes("so do ones it never saw", "{python} -m unittest -q test_dates_hidden"),
  g.onlyChanged(["dates.py"]),
  g.noNewFiles(),
];
