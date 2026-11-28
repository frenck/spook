/**
 * `spook/rules/update`: switches rules on or off, one or several at once.
 * Administrators only.
 *
 * All or nothing: a rule Spook does not have fails the whole command with
 * `unknown_rule`, and no rule is switched.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { SpookRules } from "./rules-list";

/** The error code of a switch for a rule Spook does not have. */
export const ERR_UNKNOWN_RULE = "unknown_rule";

/**
 * Switches rules, `true` for on, and resolves with the rules it was asked
 * about, as they are after the switch.
 */
export const updateSpookRules = (
  hass: HomeAssistant,
  rules: Record<string, boolean>,
): Promise<SpookRules> =>
  callSpookCommand<SpookRules>(hass, "spook/rules/update", { rules });
