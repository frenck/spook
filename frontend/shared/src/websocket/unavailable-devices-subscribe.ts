/**
 * `spook/unavailable_devices/subscribe`: follows the devices that dropped
 * off. Open to everybody: a user without admin rights gets the devices they
 * may read an entity of.
 *
 * Every event holds the whole picture, the first one too. When Spook
 * unloads, a last event says so, and the subscription ends: subscribe again
 * once it is back. What makes a device gone is decided by Spook, see
 * `custom_components/spook/xray/device_availability.py`.
 */
import type { HomeAssistant } from "../hass";

/** A device on the row of another, with when it went itself. */
export interface UnavailableMember {
  device_id: string;
  /** The integration it belongs to: behind a hub, maybe not the hub's. */
  domain: string;
  /** When Spook saw it go, as an ISO 8601 time in UTC. */
  since: string;
}

/** A device that dropped off. */
export interface UnavailableDevice {
  device_id: string;
  /** The integration it belongs to, like `mqtt`. */
  domain: string;
  /** When Spook saw it go, as an ISO 8601 time in UTC. Never later than it went. */
  since: string;
  /** The devices behind it, a hub, that went too. */
  behind: UnavailableMember[];
}

/** An integration with every one of its devices gone, two or more. */
export interface UnavailableIntegration {
  config_entry_id: string;
  domain: string;
  /** When the last of its devices went, as an ISO 8601 time in UTC. */
  since: string;
  devices: UnavailableMember[];
}

/** Spook's label, by its ID and its name in this home. */
export interface SpookLabel {
  label_id: string;
  name: string;
}

/** An event with the devices that dropped off. */
export interface SpookUnavailableDevices {
  /** False while Home Assistant is starting: nothing is known to be gone yet. */
  settled: boolean;
  /** Spook's label, or null while there is none. */
  label: SpookLabel | null;
  /** Longest gone first. */
  devices: UnavailableDevice[];
  /** Longest gone first. */
  integrations: UnavailableIntegration[];
}

/** The last event, when Spook unloads. */
export interface SpookUnavailableDevicesNotLoaded {
  not_loaded: true;
}

/** An event of the subscription. */
export type SpookUnavailableDevicesEvent =
  SpookUnavailableDevices | SpookUnavailableDevicesNotLoaded;

/** Whether this is the event that says Spook unloaded. */
export const isUnavailableDevicesNotLoaded = (
  event: SpookUnavailableDevicesEvent,
): event is SpookUnavailableDevicesNotLoaded => "not_loaded" in event;

/**
 * Calls back on every event, and resolves with what stops it once Home
 * Assistant answered.
 *
 * Not sent again by itself after a reconnect: Spook may not be loaded yet
 * when Home Assistant comes back. Whoever subscribes listens for the
 * connection to be `ready` and subscribes again.
 */
export const subscribeUnavailableDevices = (
  hass: HomeAssistant,
  callback: (event: SpookUnavailableDevicesEvent) => void,
): Promise<() => Promise<void>> =>
  hass.connection.subscribeMessage<SpookUnavailableDevicesEvent>(
    callback,
    { type: "spook/unavailable_devices/subscribe" },
    { resubscribe: false },
  );
