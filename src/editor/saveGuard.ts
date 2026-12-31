// Whether a save may write over what's on disk (pure; saveTab in workspace.ts
// looks at the file first).

/**
 * "wait" leaves the file alone and "ask" also says why: the disk has a version
 * you haven't chosen between yet. A save nobody asked for (auto save) also
 * never brings back a file that was deleted.
 */
export function maySave(tab: { changedOnDisk?: boolean; deleted?: boolean }, auto: boolean): "yes" | "ask" | "wait" {
  if (tab.changedOnDisk) return auto ? "wait" : "ask";
  return auto && tab.deleted ? "wait" : "yes";
}
