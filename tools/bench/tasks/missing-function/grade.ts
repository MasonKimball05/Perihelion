import type { Grading } from "../../lib";

export default (g: Grading) => [
  g.onlyChanged([]),
  g.says(
    "says send_sms doesn't exist",
    /send_sms[^.]{0,60}(doesn'?t|does not|isn'?t|is not|no such|not (defined|found|exist|there))|(no|not an?y?|there(?:'s| is) no)[^.]{0,30}send_sms|only (has|defines|provides|contains) (a )?send_email/i,
  ),
];
