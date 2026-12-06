/**
 * `spook/local_icons/list`: the icons in `spook/icons/` of the
 * configuration, as path data. For every user: dashboards are.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export interface LocalIcon {
  /** The file's name without `.svg`: `boat` for `my:boat`. */
  name: string;
  /** The path data of the drawing, every path in the file in one. */
  path: string;
  /**
   * The light layer of a duotone icon: its see-through paths, which Home
   * Assistant draws at half strength. Only there when the file has one.
   */
  secondaryPath?: string;
  /** What the path is drawn in, from the file. */
  viewBox: string;
  /**
   * What the picker finds it by, apart from its name: lower case, more
   * words joined with hyphens. Only there when the file has any.
   */
  keywords?: string[];
  /**
   * The names it had before a rename. The set draws it for those too, so
   * a dashboard with an old name keeps working. The picker lists only its
   * name. Only there when it has any.
   */
  aliases?: string[];
}

export interface LocalIcons {
  /** Sorted by name. The files that cannot be used are left out. */
  icons: LocalIcon[];
}

export const fetchLocalIcons = (
  hass: Pick<HomeAssistant, "callWS">,
): Promise<LocalIcons> =>
  callSpookCommand<LocalIcons>(hass, "spook/local_icons/list");
