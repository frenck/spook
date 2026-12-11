/**
 * `spook/batteries/subscribe`: follows the batteries that count. Open to
 * everybody: a user without admin rights gets the batteries they may read.
 *
 * Every event holds the whole list, the first one too. Never what Spook's
 * list holds: only what is left once it is applied. When Spook unloads, a
 * last event says so, and the subscription ends: subscribe again once it is
 * back. What counts is decided by Spook, see
 * `custom_components/spook/ectoplasms/homeassistant/websocket/batteries_subscribe.py`.
 */
import type { HomeAssistant } from "../hass";

/** An event with the batteries that count. */
export interface SpookBatteries {
  /**
   * The entity IDs of the batteries that count: a battery sensor or binary
   * sensor, not hidden, not of a phone, and not left out by Spook's list or
   * label. Not their levels: those are in the states.
   */
  batteries: string[];
}

/** The last event, when Spook unloads. */
export interface SpookBatteriesNotLoaded {
  not_loaded: true;
}

/** An event of the subscription. */
export type SpookBatteriesEvent = SpookBatteries | SpookBatteriesNotLoaded;

/** Whether this is the event that says Spook unloaded. */
export const isBatteriesNotLoaded = (
  event: SpookBatteriesEvent,
): event is SpookBatteriesNotLoaded => "not_loaded" in event;

/**
 * Calls back on every event, and resolves with what stops it once Home
 * Assistant answered.
 *
 * Not sent again by itself after a reconnect: Spook may not be loaded yet
 * when Home Assistant comes back. Whoever subscribes listens for the
 * connection to be `ready` and subscribes again.
 */
export const subscribeSpookBatteries = (
  hass: HomeAssistant,
  callback: (event: SpookBatteriesEvent) => void,
): Promise<() => Promise<void>> =>
  hass.connection.subscribeMessage<SpookBatteriesEvent>(
    callback,
    { type: "spook/batteries/subscribe" },
    { resubscribe: false },
  );
