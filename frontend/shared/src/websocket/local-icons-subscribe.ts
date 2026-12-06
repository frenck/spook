/**
 * `spook/local_icons/subscribe`: follows the icons in `spook/icons/` of the
 * configuration. For every user, like the list: dashboards are.
 *
 * The first event holds the whole set, and so does every event after a
 * change: what `spook/local_icons/list` answers. When Spook unloads, a last
 * event says so, and the subscription ends: subscribe again once it is back.
 */
import type { HomeAssistant } from "../hass";
import type { LocalIcons } from "./local-icons-list";

/** The last event, when Spook unloads. */
export interface LocalIconsNotLoaded {
  not_loaded: true;
}

/** Whether this is the event that says Spook unloaded. */
export const isLocalIconsNotLoaded = (
  event: LocalIcons | LocalIconsNotLoaded,
): event is LocalIconsNotLoaded => "not_loaded" in event;

/**
 * Calls back on every event, and resolves with what stops it once Home
 * Assistant answered.
 *
 * Not subscribed again by the connection after a reconnect: a Spook that
 * is not ready yet refuses, and that refusal would reach nobody. Whoever
 * follows subscribes again on the connection's `ready`.
 */
export const subscribeLocalIcons = (
  hass: Pick<HomeAssistant, "connection">,
  callback: (event: LocalIcons | LocalIconsNotLoaded) => void,
): Promise<() => Promise<void>> =>
  hass.connection.subscribeMessage<LocalIcons | LocalIconsNotLoaded>(
    callback,
    { type: "spook/local_icons/subscribe" },
    { resubscribe: false },
  );
