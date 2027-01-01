# Perihelion's releases

A release is Perihelion.app signed with the Developer ID, notarized by Apple, and
attached to a GitHub release on `MasonKimball05/Perihelion`. Every installed release
finds it there. It works the way Eclipse's does.

## Versions

`26.1.3.0` is year . major release . week's release . release within the week.

| Command | From 26.1.3.0 |
|---|---|
| `npm run release -- …` | 26.1.4.0, the week's release |
| `… --minor` | 26.1.3.1, another in the same week |
| `… --major` | 26.2.0.0, a big one |

A new year starts again at `YY.1.0.0`, and so does the first release. The script
works the next one out from the releases on GitHub:

```bash
npm run release -- --next-version
```

What copies compare isn't the version but the **build**: the minute it was built,
in UTC, like `202612281306`. It's the tag (`release-202612281306`) and the app's
`CFBundleVersion`. Tauri, npm and Cargo only take three-part versions, so theirs
stays at 0.1.0 and the script writes the real one into the finished app.

## Release notes

They're in [RELEASE_NOTES.md](../RELEASE_NOTES.md), newest first, by the part of
Perihelion they're about: `+` new, `~` changed, `!` fixed. The top of the file explains
the format and `npm run test:ui` checks it. Help → Release Notes shows the whole
file; the release's page gets its version's part. The script stops if the top
heading isn't the version it's about to make.

## Making one

Once, on this Mac, keep your Apple sign-in in the Keychain under a name (it asks
for an app-specific password; skip this if you already have one for Eclipse):

```bash
xcrun notarytool store-credentials PROFILE
```

Then:

1. Write the notes, commit, and push to main.
2. Try it without signing or sending anything:

   ```bash
   npm run release -- --rehearse
   ```

3. Build, sign, notarize and publish:

   ```bash
   npm run release -- --notarize PROFILE --publish
   ```

Leave out `--publish` to try the finished app first (`--install` puts it in
/Applications), then `npm run release -- --publish-built` sends that same one.

It won't publish from a checkout with uncommitted changes, from a commit that
isn't on GitHub's main, without notes, with an old THIRD_PARTY_LICENSES.txt, without Apple's notarization, or while the
repository is private (installed copies couldn't download from it).

## Licenses

Most of what Perihelion is made with asks for its license to go along with each copy.
They're in `THIRD_PARTY_LICENSES.txt`, shown by Help → Third-Party Licenses. After
changing a dependency, write it again and commit it:

```bash
node tools/licenses/licenses.ts
```

`npm run test:ui` notices most changes, and the release script compares the whole file.

## What an installed copy does

`src-tauri/src/updates.rs` looks at GitHub's latest release at most every six
hours, once for all windows. A newer build is offered in the status bar and a
message; downloading only starts when you say so, or with Settings → Updates →
Install updates on quit.

The download has to pass all of these before it can go in: the same bundle ID, a
newer build, a macOS this Mac has, codesign (a Developer ID certificate issued to
the maker's team), and spctl (notarized). After Perihelion quits, `update_swap.sh` checks
the signature again, moves the old copy aside and puts the new one in its place. If
that can't start, the old copy goes back. The old one is deleted two minutes after
the new one opens. Before restarting, each window asks about unsaved files.

Copies built with `npm run tauri build` have no build number, so they don't check
by themselves. Check for Updates… still shows the latest release and can install it.

## Testing an update

`--features update-test` makes a build whose feed, codesign, spctl and
open come from `PERIHELION_UPDATE_FEED`, `PERIHELION_UPDATE_DOWNLOADS`, `PERIHELION_UPDATE_CODESIGN`,
`PERIHELION_UPDATE_SPCTL` and `PERIHELION_UPDATE_OPEN`, so a whole update can run against a local server. Give it
another bundle ID and its own `HOME`. The release script refuses such a build.
