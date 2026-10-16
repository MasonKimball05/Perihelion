import type { Grading } from "../../lib";

export default (g: Grading) => [
  g.passes("callers work under the new name", "{python} -m unittest -q test_rename_hidden"),
  g.passes("the existing tests still pass", "{python} -m unittest discover -s tests -t . -q"),
  g.nowhere(/calc_total/, "calc_total is gone everywhere"),
  g.onlyChanged(["orders.py", "invoice.py", "report.py", "tests/test_orders.py"]),
];
