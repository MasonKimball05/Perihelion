import "./oldStorage"; // first: it renames what the files below read
import ReactDOM from "react-dom/client";
import { App } from "./App";
// Fonts ship with the app (no network): Instrument Sans for the interface,
// IBM Plex Mono for code and the terminal.
import "@fontsource-variable/instrument-sans";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/400-italic.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./styles.css";
import { Boundary } from "./ui/Boundary";
import { isWindows } from "./platform";

// Windows has a native title bar (no traffic lights to leave room for): see styles.css.
if (isWindows) document.documentElement.dataset.os = "windows";

// No <React.StrictMode>: in development it mounts components twice, which
// would start two shells per terminal and two language servers.
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <Boundary name="Perihelion">
    <App />
  </Boundary>,
);

// Perihelion keeps its state in plain modules (store.ts, the module registry), which
// React Fast Refresh can't hot-swap safely. So in development a code change
// reloads the window; CSS changes still apply live.
if (import.meta.hot) {
  import.meta.hot.on("vite:beforeUpdate", (p) => {
    if (p.updates.some((u) => u.type === "js-update")) location.reload();
  });
}
