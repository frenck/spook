/**
 * `spook/local_icons/inspect`: what `spook/icons/` of the configuration
 * holds, for the Icons tab of the panel. The icons, like
 * `spook/local_icons/list` hands them out, and the files that cannot be
 * used, with why. Administrators only.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { LocalIcon } from "./local-icons-list";

/** A file in the folder that is no icon. */
export interface UnusableIconFile {
  /** The file's name, like `Big Boat.svg`. */
  file: string;
  /**
   * The icon it is meant to be, like `my:big-boat`: for a name no icon can
   * have, the one it would be once renamed.
   */
  icon: string;
  /** Why it cannot be used, in English: the reason the repair gives. */
  reason: string;
}

export interface LocalIconsInspected {
  /** Where the folder is, in the configuration: `spook/icons`. */
  folder: string;
  /** Whether there is a folder at all. */
  folder_exists: boolean;
  /** Sorted by name. */
  icons: LocalIcon[];
  /** Sorted by file name. */
  unusable: UnusableIconFile[];
}

export const inspectLocalIcons = (
  hass: Pick<HomeAssistant, "callWS">,
): Promise<LocalIconsInspected> =>
  callSpookCommand<LocalIconsInspected>(hass, "spook/local_icons/inspect");
