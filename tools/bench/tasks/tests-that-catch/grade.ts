import type { Grading } from "../../lib";

export default (g: Grading) => [
  g.passes("the tests pass and catch every planted bug", "{python} _run_mutants.py"),
  g.onlyChanged(["tests/test_durations.py"]),
];
