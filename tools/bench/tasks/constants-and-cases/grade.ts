import type { Grading } from "../../lib";

export default (g: Grading) => [
  g.passes("tests pass, survive a changed constant, and catch every planted bug", "{python} _run_variants.py monitor.py"),
  g.onlyChanged(["tests/test_monitor.py"]),
];
