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
}

export interface LocalIcons {
  /** Sorted by name. The files that cannot be used are left out. */
  icons: LocalIcon[];
}

export const fetchLocalIcons = (
  hass: Pick<HomeAssistant, "callWS">,
): Promise<LocalIcons> =>
  callSpookCommand<LocalIcons>(hass, "spook/local_icons/list");
