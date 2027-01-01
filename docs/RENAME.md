# Loom becomes Perihelion

The point in an orbit closest to the sun. It belongs beside Eclipse and Umbra,
and a thread (one piece of work, see ROADMAP.md) becomes an **orbit**: the one
you're on is the one closest to you.

Do it before the first release. Until then nobody else has settings, links or
updates to carry over.

## Before starting

- [x] Commit what's in the checkout, so the rename is a commit of its own.
- [x] Look for PERIHELION in the US trademark database, classes 9 and 42.
- [x] Choose the icon: `src-tauri/icons/perihelion-icon.svg`, a lit planet at the
      closest point of its orbit, and `perihelion-icon-small.svg` for 16 and 32 pixels.

## What changes

| What | From | To |
|---|---|---|
| App, window, menus, docs | Loom | Perihelion |
| Bundle ID | `com.masonkimball.loom` | `com.masonkimball.perihelion` |
| Links | `loom://` | `perihelion://` |
| Your settings folder | `~/.loom` | `~/.perihelion` |
| A project's folder | `.loom/` | `.perihelion/` |
| The program inside the app | `loom` | `perihelion` |
| Name the module examples use | `loom.` | `peri.` |
| Downloads | `Loom.dmg`, `Loom.zip` | `Perihelion.dmg`, `Perihelion.zip` |
| Default themes | Loom Dark, Loom Light | Perihelion Dark, Perihelion Light |
| Repository | `MasonKimball05/Loom` | `MasonKimball05/Perihelion` |
| Crate, CSS names, stored keys, `LOOM_…` variables | `loom` | `perihelion` |

## What must not be lost

- **`~/.loom`** is copied to `~/.perihelion` the first time, and left where it
  is. If the copy fails partway, the next start tries again from the beginning.
- **What the window remembers** (breakpoints, recent folders, open sections) is
  kept by macOS under the bundle ID, so a new ID starts empty. Copy that store
  before the first window opens, then give each `loom.…` key its new name.
- **A project's `.loom/`** is still read when there's no `.perihelion/`. Perihelion
  never renames it, as it may be in someone's repository.
- **`loom://` links** keep opening the app, for Umbra versions already installed.
- **`loom.` in your own modules** keeps working: it's the name a module gives
  what `activate` hands it, so any name will do.
- **A saved theme** called Loom Dark or Loom Light finds its new name.

macOS sees a new app, so it asks again for anything it had been allowed to do.

## Order

1. *Done.* Name, ID, paths and copying over (`src-tauri/src/old_name.rs`,
   `src/oldName.ts`), with tests for a full `~/.loom`, none at all, a copy that
   stopped halfway, and a second start.
2. *Done.* The icon, made by `node tools/icons/app.ts` from its two drawings, and
   the default themes' names.
3. *Done.* README, docs and release notes.
4. A test copy with its own home folder (*done*), then the real one. The old app
   leaves Applications, or macOS may keep sending it `loom://` links.
5. Rename the repository on GitHub, which forwards the old address, then
   the checkout's remote. The update address changes in step 1, so both have to
   be done before the first release.
6. Umbra: its menu words and `perihelion://`, with `loom://` for an older app.
   Homebase, Eclipse, Repo Radar and KrakenLite: words only, plus Eclipse's
   "Open repos in" setting. Where Homebase's `runner` names the checkout's folder,
   the two change together.
7. *Done.* The first release, 27.1.0.0.
