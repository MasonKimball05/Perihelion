import type { Grading } from "../../lib";

export default (g: Grading) => [
  g.passes("tests pass and catch every planted bug", "{python} _run_variants.py audit.py"),
  g.check("uses assertLogs", /assertLogs/.test(g.file("tests/test_audit.py") ?? "")),
  g.lacks("tests/test_audit.py", /\bpatch\b|Mock\(|MagicMock/, "no mocked logger"),
  g.onlyChanged(["tests/test_audit.py"]),
];
