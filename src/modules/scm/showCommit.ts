// "Show this commit" from blame: the History tab, scrolled to and selecting
// that commit. History is KrakenLite's own page in an iframe (shared with two
// other repos, so Perihelion doesn't change it); it's same-origin, so Perihelion types the
// SHA into its search box, which jumps to the match. If History isn't
// available or hasn't loaded that far back, Perihelion opens the commit's diff of
// this one file instead.

import { basename, dirname } from "../../api";
import { registry } from "../../moduleApi";
import { toast } from "../../store";
import { openView } from "../../workspace";
import { openHistory } from "../repos";

/** The diff of one file in one commit (parent → commit), as a diff tab. */
export function openCommitDiff(top: string, sha: string, path: string, previousPath: string | null) {
  openView("scm.diff", `${basename(path)} @ ${sha.slice(0, 7)}`, { top, path, sha, previousPath: previousPath ?? "" });
}

function historyFrame(repo: string): HTMLIFrameElement | null {
  const frames = [...document.querySelectorAll<HTMLIFrameElement>("iframe.history-frame")];
  return frames.find((f) => new URL(f.src, location.href).searchParams.get("repo") === repo) ?? null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function showCommit(top: string, sha: string, path: string, previousPath: string | null) {
  if (!registry.tabViews.has("repos.history")) return openCommitDiff(top, sha, path, previousPath);
  const repo = basename(top);
  openHistory(dirname(top), repo);
  // Wait (up to ~8 s) for the History page to load its commits.
  for (let i = 0; i < 80; i++) {
    await sleep(100);
    const doc = historyFrame(repo)?.contentDocument;
    const q = doc?.getElementById("q") as HTMLInputElement | null;
    const rows = doc?.getElementById("rows");
    if (!doc || !q || !rows?.children.length) continue;
    q.value = sha;
    q.dispatchEvent(new Event("input", { bubbles: true }));
    // The search counter says "1/1" when it jumped to the commit.
    await sleep(50);
    const found = /^\d+\/\d+$/.test(doc.getElementById("qc")?.textContent ?? "");
    if (!found) {
      toast("That commit is older than History has loaded; showing its diff of this file instead.");
      openCommitDiff(top, sha, path, previousPath);
    }
    return;
  }
  openCommitDiff(top, sha, path, previousPath);
}
