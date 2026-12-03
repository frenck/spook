/**
 * `spook/sidebar_shortcuts/update`: changes a sidebar shortcut, in the
 * sidebar too. Administrators only.
 *
 * Only what changes: what is left out stays as it is now. Fails with
 * `not_found` for a shortcut Spook does not have, and with why for a path
 * that cannot be a shortcut, like `create`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { SpookSidebarShortcutFields } from "./sidebar-shortcuts-create";
import type { SpookSidebarShortcutsAnswer } from "./sidebar-shortcuts-list";

/** Resolves with every shortcut. */
export const updateSpookSidebarShortcut = (
  hass: HomeAssistant,
  shortcutId: string,
  fields: Partial<SpookSidebarShortcutFields>,
): Promise<SpookSidebarShortcutsAnswer> =>
  callSpookCommand<SpookSidebarShortcutsAnswer>(
    hass,
    "spook/sidebar_shortcuts/update",
    { ...fields, shortcut_id: shortcutId },
  );
