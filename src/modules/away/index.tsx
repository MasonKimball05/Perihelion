// Away: the PC's Homebase works through coding tasks while you're away from
// it. The local model does each one on its own branch, Claude Code reviews it
// and fixes what's left, and the branch waits here for Accept or Discard.
// The queue and the work are on the PC (homebase's internal/away); this is
// the window onto it.
//
//   api.ts           the calls (through src-tauri/src/remote.rs, away_call)
//   state.ts         the queue, polled
//   AwayView.tsx     the sidebar: mode, new task, the tasks
//   AwayDiffTab.tsx  a task's changes or log, as a tab

import { registerCommand } from "../../commands";
import { registerSidebarView, registerTabView, type PerihelionModule } from "../../moduleApi";
import { ICONS } from "../../ui/Icon";
import { remoteSettings } from "../../remote";
import { AwayBadge, AwayView } from "./AwayView";
import { AwayDiffTab } from "./AwayDiffTab";
import { refreshAway } from "./state";
import "./away.css";

export const awayModule: PerihelionModule = {
  id: "away",
  name: "Away",
  description: "Queue coding tasks for the PC to do while you're away (the local model, then Claude Code), and accept or discard what comes back.",
  activate() {
    registerSidebarView({ id: "away", title: "Away", icon: ICONS.moon, order: 45, component: AwayView, badge: AwayBadge });
    registerTabView({ id: "away.diff", component: AwayDiffTab });
    registerCommand({ id: "away.refresh", category: "Away", title: "Refresh the Queue", run: () => void refreshAway() });
    // The badge works before the view is opened, when there's a Homebase to ask.
    if (remoteSettings().homebase) void refreshAway();
  },
};
