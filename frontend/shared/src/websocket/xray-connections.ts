/**
 * `spook/xray/connections`: how each device reaches Home Assistant, for the
 * whole home, one floor or one room. Administrators only, like the rest of
 * X-ray.
 *
 * Read from what the networks hold right now: asking makes no network look
 * again. Ask again on a tick of `spook/xray/subscribe` that says `links`,
 * `devices`, `floors` or `areas`. A hop measured again at the same strength
 * ticks nothing: its `measured` moves on at the next ask. See
 * `custom_components/spook/ectoplasms/homeassistant/websocket/xray_connections.py`.
 *
 * The panel reads it through `fromAnswer` in `xray-connections-answer.ts`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { XrayLinkStrength, XrayMeasured } from "./xray-focus";
import type { XraySignalStatus } from "./xray-links";

/** A device, and how it reaches Home Assistant. */
export interface XrayConnectionsDevice {
  id: string;
  /** False for a device elsewhere, at the far end of a room's line. */
  here: boolean;
  /** A protocol, `hub` for one behind a hub, `unread` when nothing was read. */
  way: string;
  /** The drawn device that talks for it, when not itself. */
  radio: string | null;
  /** For `hub`: the hub it is behind. */
  hub: string | null;
  passes_on: boolean;
  /**
   * The networks it passes others on over, in X-ray's order, like `wifi`
   * for an access point or `bluetooth` for a proxy. Empty when none: never
   * missing. `passes_on` is whether it has any.
   */
  passes_on_over: string[];
  strength: XrayLinkStrength;
  measured: XrayMeasured | null;
  sleeps: boolean;
  says: { status: XraySignalStatus; by: string; last: boolean } | null;
  /** The integration whose reading gave its strength, like `unifi`. */
  strength_source: string | null;
  /**
   * How its integration works, by its `iot_class`: `cloud` or `local`.
   * Of the integration, never of the device.
   */
  reached_over: "cloud" | "local" | null;
  /** True when something says it has an address on your network. */
  on_network: true | null;
  /**
   * For an access point, switch or router: the clients on it Home
   * Assistant has no device for. Only a count, never who.
   */
  clients_without_device: number;
}

/** One network, for the devices asked for. */
export interface XrayConnectionsNetwork {
  protocol: string;
  devices: number;
  weak: number;
  rated: number;
  measured: XrayMeasured | null;
  routes: boolean;
  heard: boolean;
  problems: { entry_id: string; title: string; problem: string }[];
}

/** Where a line ends. */
export type XrayConnectionsEnd =
  | { kind: "device"; id: string }
  | { kind: "node"; key: string }
  | { kind: "above" | "below" | "loose" }
  /** A device elsewhere, in the room `area`: null for no room yet. */
  | { kind: "away"; id: string; area: string | null };

export interface XrayConnectionsLine {
  key: string;
  /** A protocol, `hub` for a line to a hub whose network nobody reads. */
  protocol: string;
  /** `to` is the end nearer Home Assistant. */
  from: XrayConnectionsEnd;
  to: XrayConnectionsEnd;
  strength: XrayLinkStrength;
  /**
   * Its strength is a bridge's word on a device, like a Hue Bridge's one
   * way, which measures nothing: no reading. Always false on a hop.
   */
  strength_by_word: boolean;
  measured: XrayMeasured;
  probably: boolean;
  /** The drawn devices that lean on it. */
  behind: string[];
  /**
   * How the network knows it: `route_table`, `child`, `hearing` or
   * `client_table`. Or `through_hub`: a line to the hub Home Assistant
   * registers the device behind, for a device no network names a hop of.
   * The hops in between are not known: only the hub's own word, or a weak
   * reading on the way, rates it.
   */
  known_from: string;
  /**
   * For a line to a hub, the network's own word on whether it reaches the
   * device: a bridge's, or `unreachable` for a message that was tried and
   * did not arrive. Null for every other line.
   */
  status: XraySignalStatus | null;
  /**
   * Who says it does not reach its device, when its status says so: the
   * bridge's own word, or a message that was tried and did not arrive.
   * Null otherwise, and on a line folded of devices that say it in
   * different ways.
   */
  unreachable_by: "bridge" | "tried" | null;
  /**
   * Its status is a bridge's last word, from before Home Assistant lost
   * it: never a message that failed on the device's own radio. Folded, only
   * when every device that says the status does so by its last word.
   */
  status_last: boolean;
  /** A hop of the backbone: the device it starts at passes others on. */
  backbone: boolean;
}

export interface XrayConnectionsNode {
  key: string;
  protocol: string;
  name: string;
  home: boolean;
}

/** A weak way in, weakest first. */
export interface XrayConnectionsWeak {
  key: string;
  protocol: string;
  device: string;
  area: string | null;
  to: string | null;
  to_home: boolean;
  via: string | null;
  leaning: string[] | null;
  strength: XrayLinkStrength;
  measured: XrayMeasured;
  kind: "link" | "signal" | "tried";
  broke_at: string | null;
  status: XraySignalStatus | null;
  box: boolean;
}

/** A floor's lines that leave it one way, and where they come in. */
export interface XrayConnectionsCrossing {
  /** The floors, or the areas on no floor, by ID. */
  places: string[];
  no_room: boolean;
  devices: number;
  through: { id: string; count: number }[];
}

export interface XrayConnections {
  devices: XrayConnectionsDevice[];
  networks: XrayConnectionsNetwork[];
  /**
   * Every hop a device takes in, and a line to its hub for a device no
   * network names a hop of. The whole home: all of them. A floor or room:
   * the ones that touch it, except a Bluetooth proxy elsewhere: it hears,
   * it is no way out.
   */
  lines: XrayConnectionsLine[];
  nodes: XrayConnectionsNode[];
  home_ends: string[];
  /** The key of the hop the most lean on, never a line to a hub. */
  busiest: string | null;
  weak: XrayConnectionsWeak[];
  reach_only: { entry_id: string; title: string; devices: string[] }[];
  listen_only: string[];
  hidden: { id: string; devices: number }[];
  /** Of the whole home, wherever asked. */
  oldest: { protocol: string; measured: XrayMeasured } | null;
  nothing: boolean;
  /** On a floor, the hops that leave it: a line to a hub counts in none. */
  above: XrayConnectionsCrossing | null;
  below: XrayConnectionsCrossing | null;
  loose: XrayConnectionsCrossing | null;
}

/** What to ask about: the whole home, one floor or one room. */
export type XrayConnectionsScope =
  | { kind: "home" }
  | { kind: "floor"; id: string }
  | { kind: "area"; id: string };

/** Ask for the Connections of a scope; a floor or room not there is `not_found`. */
export const fetchXrayConnections = (
  hass: HomeAssistant,
  scope: XrayConnectionsScope,
): Promise<XrayConnections> =>
  callSpookCommand<XrayConnections>(hass, "spook/xray/connections", {
    ...(scope.kind === "floor" && { floor: scope.id }),
    ...(scope.kind === "area" && { area: scope.id }),
  });
