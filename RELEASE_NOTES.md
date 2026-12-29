<!--
What's in each version of Loom, newest first: Help → Release Notes shows this
file, and a release's page on GitHub gets the top version's part of it.

  # 26.1.0.0     a version (`npm run release -- --next-version` says the next)
  ## Editor      a part of Loom (one of AREAS in src/modules/updates/notes.ts)
  + something new      ~ something changed      ! something fixed

One note a line; a long one carries on, indented, on the next. **bold**,
*italics* and `code` work. Write for the person using Loom: what they can do
now, or what no longer goes wrong. Tests check the format.
-->

# 26.1.0.0

## Editor
+ **Preview tabs:** click a file to look at it in one reused tab, its name in italics. Double-click it, or start typing,
  to keep the tab.
+ **Sticky scroll:** the class and function you're inside stay at the top as you scroll. Click one to go to its start.
+ **Parameter hints** show what a function takes as you type a call. ⇧⌘Space brings them back.
+ **Indent guides,** with the block you're in marked.

## Files & Search
+ **Go to Symbol:** ⇧⌘O for this file and ⌘T for the whole project, or type `@` or `#` in Go to File. Moving through this
  file's list shows each one before you pick it.
+ An **outline** of the file you're in, under the explorer.
+ **Links that open Loom:** `loom://open?path=…` opens a file or folder in the Loom that's already running, at a line if
  you give one. Loom asks before opening a folder you haven't opened before.

## Terminal
+ **Open in Umbra** opens a folder in the Umbra terminal: from the Terminal menu, a folder's menu in the explorer, or
  beside the terminal tabs. It shows when Umbra is installed.

## Run & Debug
+ A terminal can send Loom the errors from a command that failed. They're at the top of the Problems panel, and F4 and ⇧F4
  step through them.

## Updates
+ **Loom updates itself.** It looks for a new version a few times a day, and *Loom → Check for Updates…* looks now. Restart
  into it, or have it go in when you quit.
+ **Release notes** for every version, by the part of Loom they're about, in *Help → Release Notes*.
