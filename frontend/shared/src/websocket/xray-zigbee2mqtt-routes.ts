/**
 * `spook/xray/zigbee2mqtt_routes` and `spook/xray/zigbee2mqtt_routes_ask`:
 * the routes X-ray asked Zigbee2MQTT for, and the one request X-ray ever
 * sends to a network. Administrators only, like the rest of X-ray.
 *
 * Reading asks nothing of Zigbee2MQTT. Asking sends a request for its
 * network map, and only a person pressing the button may do that: never on
 * a page load, a reconnect, a retry or a tick. Read again on a tick of
 * `spook/xray/subscribe` that says `zigbee2mqtt_routes`. See
 * `custom_components/spook/ectoplasms/homeassistant/websocket/xray_zigbee2mqtt_routes.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand, type WebSocketError } from "./command";

/** Why a request that was sent gave no routes. */
export type XrayZigbee2MqttFailureReason = "timeout" | "error" | "unreadable";

export interface XrayZigbee2MqttFailure {
  reason: XrayZigbee2MqttFailureReason;
  at: string;
  /** Zigbee2MQTT's own words, as it gave them, for `error`. */
  error: string | null;
  /** How long it was waited for, for `timeout`. */
  minutes: number | null;
}

/** One Zigbee2MQTT network, and how its routes are. */
export interface XrayZigbee2MqttNetwork {
  /** The device of the bridge. */
  bridge: string;
  /** The config entry of the broker. */
  entry_id: string;
  /** Zigbee2MQTT's base topic, null when it cannot be told. */
  topic: string | null;
  /** The devices on this bridge. */
  devices: string[];
  /** When the request that runs now was sent, null when none runs. */
  asking_since: string | null;
  /** When the routes there are now came, null when there are none. */
  taken: string | null;
  /** How many routers did not answer that request. */
  unanswered: number | null;
  /** Why the last request gave no routes, null when it did. */
  failure: XrayZigbee2MqttFailure | null;
}

export interface XrayZigbee2MqttRoutes {
  networks: XrayZigbee2MqttNetwork[];
}

/** Why a request was not sent: nothing went to Zigbee2MQTT. */
export type XrayZigbee2MqttRefusal =
  "not_found" | "not_connected" | "offline" | "no_topic";

const REFUSALS: ReadonlySet<string> = new Set<XrayZigbee2MqttRefusal>([
  "not_found",
  "not_connected",
  "offline",
  "no_topic",
]);

/** The refusal of an ask, or undefined when it failed another way. */
export const refusalOf = (
  error: unknown,
): XrayZigbee2MqttRefusal | undefined => {
  const code =
    typeof error === "object" && error !== null
      ? (error as Partial<WebSocketError>).code
      : undefined;
  return code !== undefined && REFUSALS.has(code)
    ? (code as XrayZigbee2MqttRefusal)
    : undefined;
};

export const fetchXrayZigbee2MqttRoutes = (
  hass: HomeAssistant,
): Promise<XrayZigbee2MqttRoutes> =>
  callSpookCommand<XrayZigbee2MqttRoutes>(
    hass,
    "spook/xray/zigbee2mqtt_routes",
  );

/**
 * Asks Zigbee2MQTT for its routes. Only ever from the confirm a person
 * answered with "Ask now". Answers the network with `asking_since` set,
 * also when a request of it already ran: then nothing more was sent.
 */
export const askXrayZigbee2MqttRoutes = (
  hass: Pick<HomeAssistant, "callWS">,
  bridge: string,
): Promise<XrayZigbee2MqttNetwork> =>
  callSpookCommand<XrayZigbee2MqttNetwork>(
    hass,
    "spook/xray/zigbee2mqtt_routes_ask",
    { bridge },
  );
