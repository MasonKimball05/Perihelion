// The Snippets module: commands for inserting snippets and editing your own.
// The snippets themselves are in src/snippets/ (format, loading, completion).

import * as api from "../../api";
import { registerCommand } from "../../commands";
import type { PerihelionModule } from "../../moduleApi";
import { activeEditorReady } from "../../editor/registry";
import { languageFor } from "../../editor/languages";
import { activeFilePath, openFile, registerBeforeSave } from "../../workspace";
import { toast, update } from "../../store";
import { pick } from "../../ui/Palette";
import { insertSnippet, loadUserSnippets, snippetsDir, snippetsFor, userSnippetProblems } from "../../snippets/store";
import { snippetDetail, userSnippetTemplate } from "../../snippets/snippets";
import { showExtensionsTab } from "../extensions/ExtensionsView";

/** Palette: every snippet for this file's language. */
async function insertCommand() {
  const view = await activeEditorReady();
  const path = activeFilePath();
  if (!view || !path) return toast("Open a file first.");
  await loadUserSnippets(true);
  const lang = languageFor(path);
  const list = snippetsFor(lang.id);
  if (!list.length) {
    return toast(`No ${lang.name} snippets yet.`, "info", { label: "Add some", run: () => void editUserSnippets(lang.id) });
  }
  pick(
    `Insert a ${lang.name} snippet`,
    list.map((s) => ({
      label: s.prefix,
      detail: `${snippetDetail(s)}  (${s.source})`,
      run: () => {
        const sel = view.state.selection.main;
        insertSnippet(view, s, path, sel.from, sel.to);
        view.focus();
      },
    })),
  );
}

/** Opens ~/.perihelion/snippets/<language>.json, creating it with an example if needed. */
async function editUserSnippets(language?: string) {
  const dir = await snippetsDir();
  const open = async (lang: string) => {
    const path = `${dir}/${lang}.json`;
    const exists = await api.readFile(path).then(() => true, () => false);
    if (!exists) {
      await api.createPath(dir, true).catch(() => {});
      await api.writeFile(path, userSnippetTemplate(lang));
    }
    await openFile(path);
  };
  if (language) return open(language);
  const current = activeFilePath();
  const here = current ? languageFor(current) : null;
  const langs = ["python", "go", "html", "javascript", "typescript", "typescriptreact", "rust", "css", "markdown", "shellscript", "sql"];
  const ordered = here && here.id !== "plaintext" ? [here.id, ...langs.filter((l) => l !== here.id)] : langs;
  pick("Edit your snippets for which language?", [
    ...ordered.map((l) => ({ label: l, detail: `~/.perihelion/snippets/${l}.json`, run: () => void open(l) })),
    { label: "Snippets folder", detail: "for .code-snippets files that cover several languages", run: () => void openFolderInExplorer(dir) },
  ]);
}

async function openFolderInExplorer(dir: string) {
  await api.createPath(dir, true).catch(() => {});
  toast(`Your snippets live in ${dir}. A file named something.code-snippets can set "scope" per snippet.`);
}

export const snippetsModule: PerihelionModule = {
  id: "snippets",
  name: "Snippets",
  description: "VS Code-style snippets: from extensions and from ~/.perihelion/snippets.",
  activate() {
    registerCommand({ id: "snippets.insert", category: "Snippets", title: "Insert Snippet…", run: insertCommand });
    registerCommand({ id: "snippets.edit", category: "Snippets", title: "Configure Your Snippets…", run: () => editUserSnippets() });
    registerCommand({
      id: "snippets.browse",
      category: "Snippets",
      title: "Find Snippet Extensions…",
      run: () => {
        try {
          localStorage.setItem("perihelion.extTab", "snippets");
        } catch {
          /* fine */
        }
        update({ sidebar: "extensions", sidebarVisible: true });
        setTimeout(() => showExtensionsTab.current("snippets"), 0);
      },
    });
    // Saving one of your snippet files: use it right away, and say if it's broken.
    registerBeforeSave("snippetsReload", async (path) => {
      const dir = await snippetsDir();
      if (!path.startsWith(dir + "/")) return;
      setTimeout(async () => {
        await loadUserSnippets(true);
        const problems = userSnippetProblems().filter((p) => path.endsWith("/" + p.split(":")[0]));
        if (problems.length) toast(`Snippet file problem: ${problems[0]}`, "error");
      }, 300);
    });
    loadUserSnippets(true).catch(console.error);
  },
};
