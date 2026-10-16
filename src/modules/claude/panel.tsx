// The Claude sidebar view: Claude Code's own terminal UI, or, before it
// runs, what's needed to start it (install, log in, new or continue).

import { useEffect, useRef } from "react";
import { basename } from "../../api";
import { getState, runInTerminal, update, useStore } from "../../store";
import { displayBinding } from "../../keys";
import { keyFor } from "../../commands";
import { Icon, ICONS } from "../../ui/Icon";
import { checkClaude, claudeCommand, isReady, useClaudeStatus } from "./cli";
import { fitScreen, focusScreen, mountScreen, start, stop, useSession } from "./session";
import { shellQuote } from "./prompts";
import { useIdeConnected } from "./ide";
import { refreshAfterClaude } from "./refresh";

/** Claude's logo-ish asterisk, for the activity bar. */
export const CLAUDE_ICON = "M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9";

export function showClaude() {
  update({ sidebar: "claude", sidebarVisible: true });
  focusScreen();
}

const key = (id: string) => displayBinding(keyFor(id));

export function ClaudeView() {
  const status = useClaudeStatus();
  const session = useSession();
  const root = useStore((s) => s.root);
  const visible = useStore((s) => s.sidebarVisible && s.sidebar === "claude");
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    checkClaude();
  }, []);

  // Lend the session's screen to this view, and keep it sized to it.
  useEffect(() => {
    if (!host.current) return;
    mountScreen(host.current);
    const ro = new ResizeObserver(() => fitScreen());
    ro.observe(host.current);
    return () => ro.disconnect();
  }, []);

  // Coming back to the view: refresh anything Claude changed, and focus it.
  useEffect(() => {
    if (!visible) return;
    if (session.phase === "running") focusScreen();
    refreshAfterClaude();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // A different folder gets its own conversation.
  useEffect(() => {
    if (session.phase !== "idle" && session.root !== root) stop();
  }, [root, session.phase, session.root]);

  const live = session.phase === "running" || session.phase === "starting";
  const ide = useIdeConnected();
  const where = root ? basename(root) : "your home folder";

  return (
    <div className="claude-view">
      <div className="sidebar-toolbar">
        <span className="root-name" title={root ?? ""}>
          {live ? `Claude Code · ${where}` : "Claude Code"}
        </span>
        {isReady(status) && (
          <>
            <button className="icon-btn" title="New conversation" onClick={() => start(false).then(focusScreen)}>
              <Icon d={ICONS.plus} size={15} />
            </button>
            <button className="icon-btn" title="Continue the last conversation in this folder" onClick={() => start(true).then(focusScreen)}>
              <Icon d={ICONS.undo} size={15} />
            </button>
          </>
        )}
        {live && (
          <button className="icon-btn" title="Stop Claude" onClick={stop}>
            <Icon d={ICONS.stop} size={14} />
          </button>
        )}
      </div>
      {!live && <Intro where={where} exited={session.phase === "exited"} />}
      <div className="claude-host" ref={host} style={{ display: session.phase === "idle" ? "none" : "block" }} />
      {live && (
        <p className="claude-hint muted">
          {ide > 0 && (
            <span className="claude-ide-on" title="Claude Code is connected to Loom as its IDE: its edits open as diffs here, and it sees your selection and the editor's problems">
              ● Connected to Loom.{" "}
            </span>
          )}
          While Claude works, type your next message and press Enter to queue it: Claude Code sends it when it's done. Esc interrupts.
        </p>
      )}
    </div>
  );
}

function Intro({ where, exited }: { where: string; exited: boolean }) {
  const status = useClaudeStatus();
  if (!status) return <div className="claude-intro muted">Looking for Claude Code…</div>;

  if (!status.installed) {
    return (
      <div className="claude-intro">
        <h3>Claude Code isn't installed</h3>
        <p>
          Loom runs the <code>claude</code> command-line tool and uses your Claude subscription through it. Install it, then check again:
        </p>
        <pre>npm install -g @anthropic-ai/claude-code</pre>
        <p className="muted">
          Already installed somewhere else? Set <code>"claude": {"{"} "command": "/path/to/claude" {"}"}</code> in settings.json.
        </p>
        {status.error && <p className="muted small">{status.error}</p>}
        <button className="primary" onClick={() => checkClaude(true)}>
          Check again
        </button>
      </div>
    );
  }

  if (status.loggedIn === false) {
    return (
      <div className="claude-intro">
        <h3>Log in to Claude Code</h3>
        <p>
          Claude Code ({status.version}) is installed but not logged in. Run <code>claude</code> once in a terminal and follow its sign-in
          steps. Loom never sees your credentials.
        </p>
        <div className="claude-actions">
          <button className="primary" onClick={() => runInTerminal({ command: shellQuote(claudeCommand()), title: "claude login" })}>
            Open a terminal to log in
          </button>
          <button onClick={() => checkClaude(true)}>Check again</button>
        </div>
      </div>
    );
  }

  return (
    <div className="claude-intro">
      {exited ? <p className="muted">Claude Code has exited.</p> : <h3>Claude Code in {where}</h3>}
      <div className="claude-actions">
        <button className="primary" onClick={() => start(false).then(focusScreen)}>
          New conversation
        </button>
        <button onClick={() => start(true).then(focusScreen)}>Continue last conversation</button>
      </div>
      {!exited && (
        <ul className="claude-tips muted">
          <li>
            Select code and press <kbd>{key("claude.addSelection")}</kbd> to add it to the prompt.
          </li>
          <li>Right-click in the editor for Explain, Fix and Write Tests.</li>
          <li>While Claude is working, you can type your next message and press Enter: it waits in a queue until Claude is done.</li>
          <li>
            <kbd>{key("claude.quickExplain")}</kbd> explains the selection in a popover, without starting a conversation.
          </li>
          <li className="small">
            {status.version}
            {getState().settings.claude?.quickModel ? ` · quick answers use ${getState().settings.claude.quickModel}` : ""}
          </li>
        </ul>
      )}
    </div>
  );
}
