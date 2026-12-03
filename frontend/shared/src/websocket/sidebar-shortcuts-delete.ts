/**
 * `spook/sidebar_shortcuts/delete`: removes a sidebar shortcut, from the
 * sidebar and from disk. Administrators only.
 *
 * Fails with `not_found` for a shortcut Spook does not have, like one
 * removed in another tab already.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { SpookSidebarShortcutsAnswer } from "./sidebar-shortcuts-list";

/** Resolves with every shortcut left. */
export const deleteSpookSidebarShortcut = (
  hass: HomeAssistant,
  shortcutId: string,
): Promise<SpookSidebarShortcutsAnswer> =>
  callSpookCommand<SpookSidebarShortcutsAnswer>(
    hass,
    "spook/sidebar_shortcuts/delete",
    { shortcut_id: shortcutId },
  );
