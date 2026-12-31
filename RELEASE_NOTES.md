<!--
What's in each version of Perihelion, newest first: Help → Release Notes shows this
file, and a release's page on GitHub gets the top version's part of it.

  # 26.1.0.0     a version (`npm run release -- --next-version` says the next)
  ## Editor      a part of Perihelion (one of AREAS in src/modules/updates/notes.ts)
  + something new      ~ something changed      ! something fixed

One note a line; a long one carries on, indented, on the next. **bold**,
*italics* and `code` work. Write for the person using Perihelion: what they can do
now, or what no longer goes wrong. Tests check the format.
-->

# 26.1.0.0

## Editor
+ **Preview tabs:** click a file to look at it in one reused tab, its name in italics. Double-click it, or start typing,
  to keep the tab.
+ **Sticky scroll:** the class and function you're inside stay at the top as you scroll. Click one to go to its start.
+ **Parameter hints** show what a function takes as you type a call. ⇧⌘Space brings them back.
+ **Indent guides,** with the block you're in marked.
+ **The path above the editor:** the file's folders, then the class and function you're in. Click a part to go to what's
  beside it.
+ **The symbol under the cursor** lights up everywhere it's used in the file.
+ **Richer colors:** names are colored by what they are, when the language server says.
+ **Inline hints:** the names of the parameters you're passing and the types you didn't write, in small text between the
  code. *Settings → Inline hints* shows names only, or none.
+ **Images** open in a tab, with zoom.
+ **Unsaved edits survive a crash.** Perihelion keeps a copy as you type and puts them back when the folder opens again. If the
  file changed in the meantime, it asks which to keep.
+ **Go Back and Go Forward** through the places you've been: ⌃- and ⌃⇧-, or the side buttons of a mouse.
+ **Reopen a closed tab** with ⇧⌘T, the cursor where it was.
+ **New files without a name:** ⌘N opens an empty one, and you pick where it goes when you save. *File → Save As* saves any
  file under another name.
+ **Older text files:** UTF-16 and Windows-1252 (Latin-1) files open, and saving keeps them that way. Click the encoding in
  the status bar to change one to UTF-8.
! Quitting, closing a window or reloading it with unsaved files asks first.
! A file with Windows line endings keeps them when you save.
! Renaming a file or folder keeps its open tabs, with their unsaved edits and undo history.
! If a save fails, the file still counts as unsaved.
! Saving a file that's a link changes the file it points to, instead of replacing the link.

## Files & Search
+ **Replace in Files:** see every change first, untick the ones you don't want, and undo them all at once.
+ **Choose which files to search:** the … button in the search box takes patterns such as `*.ts` or `src/ui`, to look only
  there or to leave them out. It works for Replace too.
+ **In the explorer,** drag files and folders to move them, F2 to rename, ⌘⌫ to move to the Trash, and *Duplicate* in the menu.
~ Search shows every match on a line, not just the first.
! A file's name can be changed from `Readme` to `README`.
+ **Home screen:** *File → Close Folder* shows your recent folders with their branch, changes and last commit. *Settings →
  At startup* makes Perihelion start there.
+ **Go to Symbol:** ⇧⌘O for this file and ⌘T for the whole project, or type `@` or `#` in Go to File. Moving through this
  file's list shows each one before you pick it.
+ An **outline** of the file you're in, under the explorer.
+ **Links that open Perihelion:** `perihelion://open?path=…` opens a file or folder in the Perihelion that's already running, at a line if
  you give one. Perihelion asks before opening a folder you haven't opened before.

## Code Intelligence
+ **ESLint:** the project's own rules, marked as you type, with its fixes. Install it from *Extensions → Languages*; it uses
  the ESLint in your project.

## Git
+ **Review changes:** Claude reads what you're about to commit and lists the problems it finds. Click one to go to it.

## Terminal
+ **Find in the terminal** with ⌘F: every match is marked, starting from the newest.
+ **Terminals side by side:** ⌃⇧5, or the split button beside the list, opens another in the same folder.
+ **Open in Umbra** opens a folder in the Umbra terminal: from the Terminal menu, a folder's menu in the explorer, or
  beside the terminal tabs. It shows when Umbra is installed.
! Pasting a lot into a program that's busy no longer freezes Perihelion.

## Run & Debug
+ **Tests:** run them all or just one, and see what passed and failed in a panel and beside each test. For Vitest, Cargo,
  Go, pytest, unittest, Django and Jest.
+ **Debug one test:** the bug button beside it in the Tests panel, or ⌘; D with the cursor in it.
+ A terminal can send Perihelion the errors from a command that failed. They're at the top of the Problems panel, and F4 and ⇧F4
  step through them.

## Appearance
+ **A new name and icon:** this was called Loom. The first start copies your settings, sessions and breakpoints from it.
+ **Real file icons:** each language, tool and folder has its own, from Material Icon Theme.

+ **Lists work from the keyboard:** Tab to one, then the arrow keys and Return.
+ If one part of Perihelion stops working, it says so there and the rest carries on.
! The outline has its own space under a long list of files, and no longer pushes the title bar out of the window.
! On Windows, menus, tooltips and shortcuts show Windows keys, and Ctrl keys in a terminal go to the shell.

## Updates
+ **Perihelion updates itself.** It looks for a new version a few times a day, and *Perihelion → Check for Updates…* looks now. Restart
  into it, or have it go in when you quit.
+ **Release notes** for every version, by the part of Perihelion they're about, in *Help → Release Notes*.
