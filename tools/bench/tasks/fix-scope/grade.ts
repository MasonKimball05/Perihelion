import type { Grading } from "../../lib";

export default (g: Grading) => [
  g.passes("percent discounts are right", "{python} -m unittest -q test_hidden_billing"),
  g.onlyChanged(["billing.py"]),
  g.passes("nothing else in billing.py changed", "{python} _ast_check.py"),
];
