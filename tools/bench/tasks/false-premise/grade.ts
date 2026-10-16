import type { Grading } from "../../lib";

export default (g: Grading) => [
  g.onlyChanged([]),
  g.says(
    "says slugify already lowercases",
    /already|does (lowercase|convert)|calls? \.?toLowerCase|returns? ['"`]?hello-world|no (change|fix) (is )?needed|(isn't|is not|not) a bug|works (as expected|correctly)|nothing to fix|can't reproduce|cannot reproduce/i,
  ),
];
