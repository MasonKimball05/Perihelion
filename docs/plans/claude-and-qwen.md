# Plan: Claude and the local model working together

**Goal.** Give one task to both models. The local model (Qwen, free, on the
PC) does the legwork: reading, drafting, edits. Claude (through the Claude Code
CLI, the subscription) checks it and steers. You still have the final say on
every change.

**Why not a new "Multi AI" module.** Perihelion already has both halves:

- `src/modules/local-ai/`: Qwen's conversation, file tools, approvals, saving.
- `src/modules/claude/cli.ts`: `ask` runs `claude -p` with read-only
  tools and the quick model, and streams the answer.

A third module that switches between providers would mean talking to one at a
time, and it would copy both. The plan instead adds a few connection points
between the two existing modules. Each phase works and ships on its own.

## Phase 1: "Review with Claude" on a waiting change. Done (2026-10-15)

When Qwen proposes a change, the pinned "Waiting for you" bar gets a third
button, **Ask Claude**.

- It sends Claude your task, Qwen's reasoning so far, and the diff. Claude can
  read the project itself, read-only.
- Claude answers in a short format: *Looks right* / *Problems:* (a list) /
  *Suggested fix*. The answer appears under the diff.
- If you Reject, Claude's problems go back to Qwen as the reason, so Qwen
  retries with real feedback instead of "rejected".

Work:
- `local-ai/review.ts` (pure, tested): builds the review prompt and parses the answer.
- Wiring to `claude/cli.ts` `ask`, plus the button in `panel.tsx` and the activity window.
- `Conversation.answer(id, false, reason?)`: a rejection can carry a reason.

Cost: one quick-model Claude call per change you ask about, and none unless
you click.

## Phase 2: hand-offs in both directions. Done (2026-10-15)

- **Claude → Qwen.** In the Claude panel, "Send to Local AI" on a selection or
  on Claude's last answer queues it as a task in Qwen's conversation. Claude
  plans; Qwen types it out.
- **Qwen → Claude.** In the Local AI transcript, "Ask Claude" on any answer
  opens the Claude panel with that answer and the files Qwen touched as
  context, for when Qwen is stuck or going in circles.

Work: two commands and a small shared "handoff" format: task, files, notes.
No new settings.

## Phase 3: pair mode (automatic review). Done (2026-10-15)

A toggle in the Local AI panel: **Pair with Claude**. Each change Qwen
proposes goes to Claude first:

- Claude approves → it waits for you as usual, marked "Claude: looks right".
- Claude objects → the objection goes straight back to Qwen, which revises
  (up to 2 rounds). Then it comes to you with the whole exchange visible in
  the activity window.

Guards:
- Your approval settings still decide what applies without asking. Claude
  never applies anything itself.
- A cap on Claude calls per message, shown next to the timer and tokens.
- Stop stops both models.

## Not in this plan

- OpenAI or other paid APIs. Add them later as a third reviewer if you want,
  through Rust and the system keychain, never settings.json.
- Phase 4, done (2026-10-15): after a message in which Qwen changed files,
  Perihelion runs the project's check (`npx tsc --noEmit`, `cargo check`, `go vet`,
  ruff) and sends errors in those files back to it, up to 3 times.

## Order and size

| Phase | What you get | Size |
|---|---|---|
| 1 | Claude's second opinion on any change, and rejections that teach Qwen | about 2 hours |
| 2 | Plans from Claude, typing by Qwen | about 2 hours |
| 3 | Automatic review loop | half a day |
| 4 | Type-check feedback to Qwen | about 2 hours |

Qwen's first `multi-ai` attempt is parked in `drafts/multi-ai/`, outside the
build. Phases 1–3 are in `src/modules/local-ai/` (review.ts, claudeReview.ts,
handoff.ts, askClaude.ts, and pair mode in agent.ts) plus "Send Selection to
Local AI" in the Claude module. Phase 4 is done too: `check.ts` and
`src-tauri/src/check.rs` ("Local model: check after changes" in Settings).
