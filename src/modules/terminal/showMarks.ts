// Draws the shell's marks (marks.ts): one beside each command once it ends,
// and tells the panel's list whether something is running.

import type { IMarker, Terminal } from "@xterm/xterm";
import { describeEnd, howItEnded, jumpTo, readMark, type Ended } from "./marks";

export type CommandState = "running" | Ended;

export interface CommandMarks {
  /** The shell has said something: until then its keys are its own. */
  seen(): boolean;
  /** Scrolls to the command before or after what's shown. */
  jump(step: 1 | -1): void;
  dispose(): void;
}

export function showMarks(term: Terminal, onState: (s: CommandState) => void): CommandMarks {
  /** Where each command was typed. xterm keeps them in place, and drops the ones that scroll out of memory. */
  const commands: IMarker[] = [];
  let prompt: IMarker | undefined;
  let seen = false;
  let running: { at: IMarker; since: number } | null = null;

  const osc = term.parser.registerOscHandler(133, (data) => {
    seen = true;
    const mark = readMark(data);
    if (mark?.is === "prompt") {
      prompt = term.registerMarker(0);
    } else if (mark?.is === "start") {
      const at = prompt && !prompt.isDisposed ? prompt : term.registerMarker(-1);
      if (!at) return true;
      running = { at, since: Date.now() };
      commands.push(at);
      at.onDispose(() => commands.splice(commands.indexOf(at), 1));
      onState("running");
    } else if (mark?.is === "end" && running) {
      const { at, since } = running;
      running = null;
      const how = howItEnded(mark.code);
      const says = describeEnd(mark.code, Date.now() - since);
      onState(how);
      if (at.isDisposed) return true; // `clear` took it away
      term.registerDecoration({ marker: at, width: 1 })?.onRender((el) => {
        el.className = `xterm-decoration command-mark ${how}`;
        el.title = says;
      });
    }
    return true;
  });

  return {
    seen: () => seen,
    jump: (step) => {
      const to = jumpTo(commands.map((m) => m.line), term.buffer.active.viewportY, step);
      if (to !== null) term.scrollToLine(to);
      else if (step > 0) term.scrollToBottom();
    },
    dispose: () => osc.dispose(),
  };
}
