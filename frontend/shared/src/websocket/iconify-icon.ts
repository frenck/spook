/**
 * `spook/iconify/icon`: one icon of Iconify, picked to save. Cleaned, with
 * what changed, its set and licence, a name that is free, and the keywords
 * it comes with. Writes nothing. Administrators only.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { IconifySet } from "./iconify-sets";
import type { CleanedIcon, CleaningRefusal } from "./local-icons-clean";

export interface IconifyIcon {
  /** Like `lucide:heater`. */
  icon: string;
  set: IconifySet;
  /** Its own name, or with its set's when that is taken: `lucide-heater`. */
  name: string;
  /** Whether `spook/icons/` has an icon or file of that name already. */
  taken: boolean;
  /** The words of its name, its set's categories, and what was searched. */
  keywords: string[];
  cleaned?: CleanedIcon;
  refused?: CleaningRefusal;
}

export const fetchIconifyIcon = (
  hass: Pick<HomeAssistant, "callWS">,
  icon: string,
  query?: string,
): Promise<IconifyIcon> =>
  callSpookCommand<IconifyIcon>(hass, "spook/iconify/icon", {
    icon,
    ...(query ? { query } : {}),
  });
