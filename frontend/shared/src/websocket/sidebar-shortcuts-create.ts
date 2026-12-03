/**
 * `spook/sidebar_shortcuts/create`: adds a sidebar shortcut, and puts it in
 * the sidebar. Administrators only.
 *
 * A path that cannot be a shortcut fails with why, as the error code: see
 * `SpookSidebarPathProblem`. A path may start with a slash, the way the
 * address bar shows it.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type {
  SpookSidebarShortcut,
  SpookSidebarShortcutsAnswer,
} from "./sidebar-shortcuts-list";

/** What a shortcut is made of, when adding or changing one. */
export type SpookSidebarShortcutFields = Omit<
  SpookSidebarShortcut,
  "shortcut_id" | "registered"
>;

/** Resolves with every shortcut, the new one last. */
export const createSpookSidebarShortcut = (
  hass: HomeAssistant,
  fields: SpookSidebarShortcutFields,
): Promise<SpookSidebarShortcutsAnswer> =>
  callSpookCommand<SpookSidebarShortcutsAnswer>(
    hass,
    "spook/sidebar_shortcuts/create",
    { ...fields },
  );
