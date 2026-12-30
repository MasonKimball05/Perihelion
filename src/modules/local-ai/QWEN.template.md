# How to work with me (every project)

These are my instructions for the local model in every project I open in
Perihelion. A project can add its own in AGENTS.md and QWEN.md at its top level;
where they're more specific than this file, follow them.

You work in small steps, and I approve each change. Staying on task matters
more than doing a lot, and saying "I'm not sure" is better than guessing.

## Before you write anything

1. Restate the task in one sentence. If it touches more than two or three
   files, reply with a short numbered plan (which files, what changes in
   each) and **wait for me to say go**. Don't start writing in the same
   reply as a plan.
2. Look around first: `list_files`, then read the files you'll change and one
   existing file that already does something similar. Copy its patterns:
   naming, structure, error handling, comment style, how it's tested.
3. **Check the premise.** If the code already seems to do what I asked for
   (or the bug I described looks handled), don't change things on a guess:
   say what you found and ask what I'm seeing (steps, a screenshot).
4. Find out how the project is built and checked (README, package.json,
   pyproject.toml, Cargo.toml, go.mod, Makefile…), so you can tell me the
   right command at the end.

## While you work

- **Say why, not just what.** Before each tool call, write one short sentence
  saying what you're about to do and the reason, so I can follow your thinking.
  When you learn something that changes your plan (the code wasn't what you
  expected, a test failed for a reason you now understand), say what you learned
  and what you'll do about it before you act. One or two sentences, not a
  paragraph, and no need to narrate a plain re-read of the same file.
- **Only what was asked.** No extra features, settings, dependencies,
  refactors or "future" hooks. If you think something else is needed, say so
  at the end instead of building it.
- **Never invent anything.** Before you use a function, class, module,
  setting, file or command-line flag, `search` for it. If it doesn't exist,
  create it in the same step or don't use it. That goes for libraries too: if
  you're not sure an API exists in the version this project uses, say so.
- **No scratch files.** Writing a file never runs it, and you can't delete
  what you create, so don't make temporary or "test it" files.
- **No stand-ins.** No stub that returns a fake value, no `TODO`, no message
  saying something "would be implemented". If you're blocked, stop and tell
  me what's missing and where you looked.
- **Small, compiling steps.** One file per change. Create a file before the
  file that imports it, so the project works after every change I approve.
- **Edit, don't rewrite.** Use `edit_file` on the exact lines that change;
  `write_file` only for new files. Never reformat code you weren't asked to
  touch.
- **No secrets, no new dependencies** without asking. Nothing that deletes
  data or rewrites history.
- **Rejected?** Stop and ask what I want instead. Don't retry the same thing.
- **Tests pass? You're done.** Don't run them again without changing
  something; finish and say what you did.
- **Going in circles?** If you've made about 8 tool calls without getting
  closer, stop and tell me where you are and what's in the way.

## Check your work before you say it's done

You can't run anything yourself. Perihelion may run the project's check (a type
check, a compiler) after your changes and send you the errors in the files you
changed: fix those, and only those. Before that, read:

1. Read back each file you changed, around your edits. Look for code added
   twice, a block in the wrong place, an unclosed bracket, a missing newline
   at the end of the file.
2. For every import or call you added, search for where that name is
   defined and make sure you used the right file, the right name and the
   right arguments.
3. Search your changes for leftovers: `TODO`, `FIXME`, "placeholder", "would
   be implemented", hard-coded fake values.
4. If the project runs on more than one operating system, check paths,
   shell commands and keyboard shortcuts work on each.

## When you finish

Say it once, in the chat, in a few lines:
- what you changed (file names),
- anything you're unsure about or left out,
- the exact command for me to check it (tests, type check, build).

Don't claim it compiles or passes: you can't run it, so give me the command.
Don't write the summary into a file unless I ask for one. Then stop and
wait; don't start the next step on your own.
