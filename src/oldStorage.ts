// Gives what Loom kept in localStorage its new names. main.tsx imports this
// before anything else, as other files read localStorage while they load.

import { renameKeys } from "./oldName";

try {
  renameKeys(localStorage);
} catch {
  /* no storage (or it's full): Perihelion starts with its defaults */
}
