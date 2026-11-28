/**
 * `spook/held_automations/subscribe`: follows the automations Spook holds,
 * snoozed or turned on for a while. Open to everybody: a user without admin
 * rights gets the automations they may read.
 *
 * Every event holds the whole list, the first one too, so one event on its
 * own is always the full picture. When Spook unloads, a last event says so,
 * and the subscription ends: subscribe again once it is back.
 */
import type { HomeAssistant } from "../hass";

/** One automation Spook holds. */
export interface HeldAutomation {
  /** The state it is held in: `off` is a snooze, `on` turned on for a while. */
  state: "on" | "off";
  /** When it goes back, as an ISO 8601 time in UTC. */
  until: string;
}

/** Every automation Spook holds, by its entity ID. */
export type HeldAutomations = Record<string, HeldAutomation>;

/** An event with the automations Spook holds. */
export interface SpookHeldAutomations {
  held: HeldAutomations;
}

/** The last event, when Spook unloads. */
export interface SpookHeldAutomationsNotLoaded {
  not_loaded: true;
}

/** An event of the subscription. */
export type SpookHeldAutomationsEvent =
  SpookHeldAutomations | SpookHeldAutomationsNotLoaded;

/** Whether this is the event that says Spook unloaded. */
export const isHeldAutomationsNotLoaded = (
  event: SpookHeldAutomationsEvent,
): event is SpookHeldAutomationsNotLoaded => "not_loaded" in event;

/**
 * Calls back on every event, and resolves with what stops it once Home
 * Assistant answered.
 *
 * Not sent again by itself after a reconnect: Spook may not be loaded yet
 * when Home Assistant comes back, and a subscription the connection sends
 * again on its own fails without anybody hearing of it. Whoever subscribes
 * listens for the connection to be `ready` and subscribes again.
 */
export const subscribeHeldAutomations = (
  hass: HomeAssistant,
  callback: (event: SpookHeldAutomationsEvent) => void,
): Promise<() => Promise<void>> =>
  hass.connection.subscribeMessage<SpookHeldAutomationsEvent>(
    callback,
    { type: "spook/held_automations/subscribe" },
    { resubscribe: false },
  );
