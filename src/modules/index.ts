// Every module Loom loads, in order. Add yours here.
// Turn one off without deleting it: "disabledModules": ["repos"] in settings.json.

import type { LoomModule } from "../moduleApi";
import { coreModule } from "./core";
import { reposModule } from "./repos";
import { extensionsModule } from "./extensions";
import { scmModule } from "./scm";
import { runModule } from "./run";

export const MODULES: LoomModule[] = [coreModule, scmModule, runModule, reposModule, extensionsModule];
