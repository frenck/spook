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

/**
 * Where an icon for the browser tab is uploaded: through Spook, into Home
 * Assistant's own image upload. Spook writes down what it uploaded, and only
 * takes one of those as the icon, and only ever deletes one of those.
 * Administrators only.
 */
export const BROWSER_TAB_ICON_UPLOAD = "/api/spook/browser_tab/icon";

/** The name an icon is uploaded under, for who looks through the images. */
export const BROWSER_TAB_ICON_NAME = "spook-browser-tab-icon";

/**
 * The smallest an icon is, in pixels, both ways: the biggest size Home
 * Assistant serves a smaller copy of an image in. Smaller, and that copy is
 * smaller than the manifest says.
 */
export const BROWSER_TAB_ICON_SMALLEST = 512;

/** Changes these settings, and resolves with every setting as it is now. */
export const updateSpookSettings = (
  hass: HomeAssistant,
  settings: Partial<SpookSettings>,
): Promise<SpookSettingsEvent> =>
  callSpookCommand<SpookSettingsEvent>(hass, "spook/settings/update", settings);
