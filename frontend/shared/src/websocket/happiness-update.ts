/**
 * `spook/happiness/update`: switches checks of Spook's happiness off or on,
 * one or several at once. Administrators only.
 *
 * Only the checks with `can_switch_off`. All or nothing: any other fails the
 * whole command with `cannot_switch`, and no check is switched. Spook's own
 * rules go through `spook/rules/update`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/**
 * Switches checks, `true` for on. The happiness without them comes over
 * `spook/happiness/subscribe`.
 */
export const updateSpookHappiness = (
  hass: HomeAssistant,
  checks: Record<string, boolean>,
): Promise<null> =>
  callSpookCommand<null>(hass, "spook/happiness/update", { checks });
