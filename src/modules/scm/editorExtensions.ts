// What Source Control adds to every file editor: change markers against the
// staged copy (changeGutter.ts) and blame (blame.ts). FileEditor.tsx includes
// this next to the conflict resolver.

import { Prec, type Extension } from "@codemirror/state";
import { blameExtension } from "./blame";
import { changeGutterExtension } from "./changeGutter";

export function scmEditorExtensions(path: string): Extension {
  // Blame sits left of the line numbers (highest precedence comes first);
  // change bars sit next to the text.
  return [Prec.highest(blameExtension(path)), changeGutterExtension(path)];
}
