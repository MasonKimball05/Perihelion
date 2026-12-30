# Loom becomes Perihelion

The point in an orbit closest to the sun. It belongs beside Eclipse and Umbra,
and a thread (one piece of work, see ROADMAP.md) becomes an **orbit**: the one
you're on is the one closest to you.

Do it before the first release. Until then nobody else has settings, links or
updates to carry over.

## Before starting

- [ ] Commit what's in the checkout, so the rename is a commit of its own.
- [ ] Look for PERIHELION in the US trademark database, classes 9 and 42.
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
| Command in a terminal | `loom` | `peri` |
| Name your modules use | `loom.` | `peri.` |
| Downloads | `Loom.dmg`, `Loom.zip` | `Perihelion.dmg`, `Perihelion.zip` |
| Default themes | Loom Dark, Loom Light | Perihelion Dark, Perihelion Light |
| Repository | `MasonKimball05/Loom` | `MasonKimball05/Perihelion` |
| Crate, CSS names, stored keys, `LOOM_…` variables | `loom` | `perihelion` |

## What must not be lost

- **`~/.loom`** is copied to `~/.perihelion` the first time, and left where it
  is. If the copy fails partway, the next start tries again from the beginning.
- **What the window remembers** (breakpoints, recent folders, open sections) is
  kept by macOS under the bundle ID, so a new ID starts empty. Copy that store
  before the first window opens, then read each `loom.…` key under its new name.
- **A project's `.loom/`** is still read when there's no `.perihelion/`. Loom
  never renames it, as it may be in someone's repository.
- **`loom://` links** keep opening the app, for Umbra versions already installed.
- **`loom.` in your own modules** keeps working beside `peri.`.
- **A saved theme** called Loom Dark or Loom Light finds its new name.

macOS sees a new app, so it asks again for anything it had been allowed to do.

## Order

1. Name, ID, paths and copying over, with tests for each line above: a full
   `~/.loom`, none at all, a copy that stopped halfway, and a second start.
2. Icon and default themes. `npx tauri icon` makes every size from one drawing, so
   the 16 and 32 pixel ones in `icon.icns` and `icon.ico` are put in afterwards.
3. README, docs and release notes.
4. A test copy with its own home folder, then the real one. The old app leaves
   Applications, or macOS may keep sending it `loom://` links.
5. Rename the repository on GitHub, which forwards the old address, then
   the checkout's remote. The update address changes in step 1, so both have to
   be done before the first release.
6. Umbra: its menu words and `perihelion://`, with `loom://` for an older app.
   Homebase, Eclipse, Repo Radar and KrakenLite: words only, plus Eclipse's
   "Open repos in" setting. The checkout's folder keeps its name until Homebase's
   `runner` path can change with it.
7. The first release.
