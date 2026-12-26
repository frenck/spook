/**
 * Open in VS Code, in the menus of Home Assistant itself: the part every
 * page pays for.
 *
 * It waits for the pages of automations, scripts and scenes, and for a
 * dashboard somebody edits. The rest is a chunk of its own, which loads with
 * the first of those, and only for an administrator: Spook hands nobody else
 * a saved document.
 */
import { afterUpdate } from "./after-update";
import { getHass } from "./page";

const DASHBOARD = "hui-root";
const PAGES = [
  "ha-automation-editor",
  "ha-automation-picker",
  "ha-script-editor",
  "ha-script-picker",
  "ha-scene-editor",
  "ha-scene-dashboard",
  DASHBOARD,
];

interface DashboardElement extends HTMLElement {
  lovelace?: { editMode?: boolean };
}

export function watchMenus(): void {
  for (const tag of PAGES) {
    afterUpdate<DashboardElement>(tag, (page) => {
      if (tag === DASHBOARD && !page.lovelace?.editMode) {
        return;
      }

      if (!getHass()?.user?.is_admin) {
        return;
      }

      // In time for the first menu: one that is open does not change
      // anymore. The chunk catches its own errors.
      import("./open-in-vscode/menus").then(
        (module) => module.follow(page),
        () => {},
      );
    });
  }
}
