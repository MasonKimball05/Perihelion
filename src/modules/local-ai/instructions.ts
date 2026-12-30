// The instruction files the local model follows (agent.ts, projectRules):
// yours for every project, ~/.perihelion/QWEN.md, and the open project's QWEN.md.
// The commands open them, creating them first from a starting point.

import * as api from "../../api";
import { getState, toast } from "../../store";
import { openFile } from "../../workspace";
import { globalRulesPath } from "./state";
import TEMPLATE from "./QWEN.template.md?raw";

async function exists(path: string): Promise<boolean> {
  return api.readFile(path).then(
    () => true,
    () => false,
  );
}

async function openOrCreate(path: string, text: string, created: string) {
  if (!(await exists(path))) {
    await api.writeFile(path, text);
    toast(created);
  }
  await openFile(path);
}

/** ~/.perihelion/QWEN.md, from the universal template the first time. */
export async function editGlobalInstructions() {
  await openOrCreate(
    await globalRulesPath(),
    TEMPLATE,
    "Created ~/.perihelion/QWEN.md from Perihelion's template. The local model reads it at the start of every new conversation, in every project.",
  );
}

/** The open project's QWEN.md, with headings for what's specific to it. */
export async function editProjectInstructions() {
  const root = getState().root;
  if (!root) return toast("Open a folder first.");
  const name = api.basename(root);
  await openOrCreate(
    `${root.replace(/[\\/]+$/, "")}/QWEN.md`,
    `# For the local model in ${name}\n\n` +
      `Your instructions for every project (~/.perihelion/QWEN.md) still apply. This file adds what's specific to ${name}.\n\n` +
      `## How it's built and checked\n\n- \n\n## Where things live\n\n- \n\n## Don't\n\n- \n`,
    `Created QWEN.md in ${name}. Fill in what's specific to this project; the local model reads it at the start of every new conversation here.`,
  );
}
