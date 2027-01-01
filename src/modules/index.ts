// Every module Perihelion loads, in order. Add yours here.
// Turn one off without deleting it: "disabledModules": ["repos"] in settings.json.

import type { PerihelionModule } from "../moduleApi";
import { coreModule } from "./core";
import { reposModule } from "./repos";
import { extensionsModule } from "./extensions";
import { scmModule } from "./scm";
import { runModule } from "./run";
import { testsModule } from "./tests";
import { workbenchModule } from "./workbench";
import { settingsUiModule } from "./settings-ui";
import { refactorModule } from "./refactor";
import { symbolsModule } from "./symbols";
import { claudeModule } from "./claude";
import { localAiModule } from "./local-ai";
import { historyModule } from "./history";
import { previewModule } from "./preview";
import { debugModule } from "./debug";
import { snippetsModule } from "./snippets";
import { awayModule } from "./away";
import { bookmarksModule } from "./bookmarks";
import { editHereModule } from "./edit-here";
import { compareModule } from "./compare";
import { moveInModule } from "./move-in";
import { updatesModule } from "./updates";
import { licensesModule } from "./licenses";
import { markdownPreviewModule } from "./markdown-preview";

export const MODULES: PerihelionModule[] = [coreModule, scmModule, runModule, testsModule, reposModule, extensionsModule, workbenchModule, settingsUiModule, refactorModule, symbolsModule, claudeModule, localAiModule, previewModule, debugModule, snippetsModule, historyModule, awayModule, markdownPreviewModule, bookmarksModule, compareModule, editHereModule, moveInModule, updatesModule, licensesModule];
