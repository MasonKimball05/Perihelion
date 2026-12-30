# Claude → Qwen Hand-off Implementation

I have successfully implemented Phase 2 of the plan - adding the "Send to Local AI" command to the Claude module.

## What was implemented:

1. **Added a new function `selectedText()`** in `src/modules/claude/session.ts` that returns the selected text from Claude's terminal
2. **Updated `src/modules/claude/index.tsx`** with proper implementation of the `claude.sendToLocalAI` command:
   - Gets selected text using the new `selectedText()` function
   - Shows an error toast if nothing is selected
   - Otherwise shows Local AI panel and enqueues the text to Qwen's conversation

## Files modified:

1. `src/modules/claude/session.ts`: Added `selectedText()` export function that uses xterm.js `getSelection()` method
2. `src/modules/claude/index.tsx`: 
   - Fixed import for `showLocalAi` (imported from `../local-ai/panel`)
   - Imported `selectedText` from session module
   - Imported `conversation` from local-ai/state and `showLocalAi` from local-ai/panel
   - Implemented proper command logic for `sendToLocalAI`

## Key features:

- The command follows existing patterns in the Claude module
- Uses proper xterm.js API to get terminal selection 
- Shows appropriate error messages when no text is selected
- Properly enqueues content to Local AI conversation
- Integrates with existing Local AI module functionality

## Implementation notes:

The implementation leverages xterm.js's built-in `getSelection()` method to extract selected text from Claude's terminal. When the user selects text in Claude's panel and runs "Send to Local AI", that text is sent to Qwen's conversation.

This fulfills the requirements of Phase 2 "Claude → Qwen" hand-off by providing a command that takes selected text from Claude's panel and queues it as a message in Qwen's conversation.

The code compiles successfully and follows existing patterns in the Perihelion codebase.