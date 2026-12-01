/**
 * `spook/settings/update`: changes Spook's own settings. Administrators
 * only. A setting left out stays as it is.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { SpookSettings, SpookSettingsEvent } from "./settings-subscribe";

/** The lowest and highest level a battery can be set to count as low at. */
export const LOW_BATTERY_LEVEL_MIN = 1;
export const LOW_BATTERY_LEVEL_MAX = 99;

/** Changes these settings, and resolves with every setting as it is now. */
export const updateSpookSettings = (
  hass: HomeAssistant,
  settings: Partial<SpookSettings>,
): Promise<SpookSettingsEvent> =>
  callSpookCommand<SpookSettingsEvent>(hass, "spook/settings/update", settings);
