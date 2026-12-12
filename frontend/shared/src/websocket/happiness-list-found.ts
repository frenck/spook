/**
 * `spook/happiness/list_found`: the devices and integrations behind the
 * checks of Spook's happiness, by name. Administrators only, like the
 * happiness.
 *
 * Only the checks that can name what they found are in it. Not followed
 * live: ask again on an event of `spook/happiness/subscribe`.
 */
import type { ConfigEntryReason } from "../config-entry";
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

export type HappinessFoundKind = "device" | "config_entry";

/** One thing a check found. */
export interface HappinessFound {
  kind: HappinessFoundKind;
  /** The ID of the device, or of the config entry. */
  thing_id: string;
  /** Whether it counts, or is still in its hours, or never counts alone. */
  counts: boolean;
  /**
   * When Spook first saw it, as an ISO 8601 time in UTC. It can have been
   * there for longer. None for a check that does not keep it.
   */
  first_seen: string | null;
  /** The name of the device, or the title of the config entry. */
  name: string;
  /** The name of the area a device is in. */
  area: string | null;
  /** For a config entry: its integration, and why it is in trouble. */
  integration: ConfigEntryReason | null;
}

export interface HappinessFoundAnswer {
  /** By the key of the check, as in the happiness. The oldest first. */
  found: Record<string, HappinessFound[]>;
}

export const fetchHappinessFound = (
  hass: HomeAssistant,
): Promise<HappinessFoundAnswer> =>
  callSpookCommand<HappinessFoundAnswer>(hass, "spook/happiness/list_found");
