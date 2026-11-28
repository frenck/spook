/**
 * `spook/rules/subscribe`: follows Spook's rules. Administrators only.
 *
 * The first event holds every rule. After that, an event holds the rules
 * that changed: switched, or what they found. When Spook unloads, a last
 * event says so, and the subscription ends: subscribe again once it is
 * back.
 */
import type { HomeAssistant } from "../hass";
import type { SpookRules } from "./rules-list";

/** The last event, when Spook unloads. */
export interface SpookRulesNotLoaded {
  not_loaded: true;
}

/** An event of the subscription. */
export type SpookRulesEvent = SpookRules | SpookRulesNotLoaded;

/** Whether this is the event that says Spook unloaded. */
export const isRulesNotLoaded = (
  event: SpookRulesEvent,
): event is SpookRulesNotLoaded => "not_loaded" in event;

/**
 * Calls back on every event, and resolves with what stops it once Home
 * Assistant answered.
 */
export const subscribeSpookRules = (
  hass: HomeAssistant,
  callback: (event: SpookRulesEvent) => void,
): Promise<() => Promise<void>> =>
  hass.connection.subscribeMessage<SpookRulesEvent>(callback, {
    type: "spook/rules/subscribe",
  });
