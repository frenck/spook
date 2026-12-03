/**
 * `spook/sidebar_shortcuts/list`: Spook's sidebar shortcuts, in the order
 * they were added. Administrators only.
 *
 * A shortcut is an item in Home Assistant's sidebar that opens a page
 * inside Home Assistant, like Settings > Tools at `config/tools`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export interface SpookSidebarShortcut {
  /** Its own ID, which stays when anything else of it changes. */
  shortcut_id: string;
  title: string;
  /** Like `mdi:hammer`. */
  icon: string;
  /** Without the leading slash, like `config/tools`. */
  path: string;
  require_admin: boolean;
  /**
   * False when it is not in the sidebar: something else had a page at its
   * path when Spook set up, like a `panel_custom` in YAML.
   */
  registered: boolean;
}

/** What every sidebar shortcut command answers with. */
export interface SpookSidebarShortcutsAnswer {
  shortcuts: SpookSidebarShortcut[];
}

/**
 * Why a path cannot be a shortcut, as the error code of `create` and
 * `update`.
 *
 * - `invalid`: not a path inside Home Assistant, like a full URL.
 * - `one_part`: a page of its own, not a page inside another one.
 * - `unknown_page`: its first part is no page of Home Assistant.
 * - `taken`: a page or another shortcut is there already.
 */
export type SpookSidebarPathProblem =
  "invalid" | "one_part" | "unknown_page" | "taken";

/** The panel's component name of every shortcut. */
export const SIDEBAR_SHORTCUT_COMPONENT = "spook-shortcut";

export const fetchSpookSidebarShortcuts = (
  hass: HomeAssistant,
): Promise<SpookSidebarShortcutsAnswer> =>
  callSpookCommand<SpookSidebarShortcutsAnswer>(
    hass,
    "spook/sidebar_shortcuts/list",
  );
