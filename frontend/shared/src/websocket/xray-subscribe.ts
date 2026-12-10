/**
 * `spook/xray/subscribe`: hears when the home in X-ray changed. A tick, a
 * moment after the change, saying what changed. Ask again for what a page
 * shows. Administrators only, like the overview it is for.
 *
 * When Spook unloads, a last event says so, and the subscription ends:
 * subscribe again once it is back.
 */
import type { HomeAssistant } from "../hass";

/** What changed in the home. */
export interface XrayTick {
  /**
   * Which of `floors`, `areas`, `devices`, `entities`, `states` and `links`
   * changed.
   * `states`: a device became reachable or not, or its battery changed.
   * `links`: a real link of a device came, went, or changed its strength in
   * words; `areas` are where those devices are.
   * `problems`: a repair came, went or was ignored; it names no areas, ask
   * `spook/xray/problems` again.
   * `usages`: what uses what may have changed; it names no areas. A repair
   * can move with what its automation names: ask `spook/xray/problems`
   * again too.
   * `zigbee2mqtt_routes`: a request for Zigbee2MQTT's routes started,
   * answered or failed; it names no areas. Ask
   * `spook/xray/zigbee2mqtt_routes` and `spook/xray/links` again.
   */
  changed: string[];
  /** The areas whose content changed, null for the devices in no room. */
  areas: (string | null)[];
}

/** The last event, when Spook unloads. */
export interface XrayNotLoaded {
  not_loaded: true;
}

export type XrayEvent = XrayTick | XrayNotLoaded;

/** Whether this is the event that says Spook unloaded. */
export const isXrayNotLoaded = (event: XrayEvent): event is XrayNotLoaded =>
  "not_loaded" in event;

/**
 * Calls back on every tick, and resolves with what stops it once Home
 * Assistant answered.
 *
 * Not sent again by itself after a reconnect: Spook may not be loaded yet
 * when Home Assistant comes back. Whoever subscribes listens for the
 * connection to be `ready` and subscribes again.
 */
export const subscribeXray = (
  hass: HomeAssistant,
  callback: (event: XrayEvent) => void,
): Promise<() => Promise<void>> =>
  hass.connection.subscribeMessage<XrayEvent>(
    callback,
    { type: "spook/xray/subscribe" },
    { resubscribe: false },
  );
