/**
 * `spook/settings/update`: changes Spook's own settings. Administrators
 * only. A setting left out stays as it is. A text setting that is `null` or
 * empty is unset.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type {
  SpookNumberSettings,
  SpookSettings,
  SpookSettingsEvent,
} from "./settings-subscribe";

/** What each number can be, the lowest and the highest, like Spook has it. */
export const SETTING_LIMITS: Record<
  keyof SpookNumberSettings,
  { lowest: number; highest: number }
> = {
  low_battery_level: { lowest: 1, highest: 99 },
  unused_custom_integrations_grace_days: { lowest: 1, highest: 365 },
  tidiness_grace_days: { lowest: 1, highest: 30 },
  happiness_counts_after_hours: { lowest: 1, highest: 168 },
  failed_integrations_after_minutes: { lowest: 1, highest: 1440 },
  backup_late_days: { lowest: 1, highest: 30 },
};

/** The most characters a browser tab title can have, like Spook has it. */
export const BROWSER_TAB_TITLE_LONGEST = 64;

/** Changes these settings, and resolves with every setting as it is now. */
export const updateSpookSettings = (
  hass: HomeAssistant,
  settings: Partial<SpookSettings>,
): Promise<SpookSettingsEvent> =>
  callSpookCommand<SpookSettingsEvent>(hass, "spook/settings/update", settings);
