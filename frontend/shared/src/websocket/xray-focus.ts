/**
 * `spook/xray/focus`: one thing in X-ray, and everything it hangs together
 * with. A device, or an entity with its device: where it is, its way home,
 * what connects through it, its parts and its twins. Administrators only,
 * like the overview.
 *
 * A device or an entity that does not exist fails with `not_found`. There
 * is no subscription of its own: ask again on a tick of
 * `spook/xray/subscribe`. See `async_focus` in
 * `custom_components/spook/xray/model.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { XrayAreaDevice, XrayAreaEntity, XrayLinkKind } from "./xray-area";
import type { XraySignal } from "./xray-links";
import type { XrayDevice } from "./xray-overview";

/**
 * Since when a device is not reachable. `exact` false means "at least
 * since": Home Assistant started, or Spook did, while it was already gone.
 * `at` is null while nobody knows yet.
 */
export interface XrayUnavailableSince {
  /** An ISO 8601 moment, or null when nobody knows yet. */
  at: string | null;
  exact: boolean;
}

/** An area, the way a room on the walk shows it. */
export interface XrayFocusArea {
  id: string;
  name: string;
  floor: string | null;
  icon: string | null;
  /** The physical things in it: twins count once. */
  things: number;
}

export interface XrayFocusFloor {
  id: string;
  name: string;
  level: number | null;
  icon: string | null;
}

/** The entity asked for, when it was one. */
export interface XrayFocusEntity extends XrayAreaEntity {
  /** Its own area, or else its device's. Null for none. */
  area: string | null;
  /** Its device, null for one without, like a helper. */
  device: string | null;
  /** Not hidden, not a setting or a diagnostic. */
  main: boolean;
  disabled: boolean;
}

/** An entity of the device, placed in another area than the device. */
export interface XrayFocusEntityElsewhere extends XrayAreaEntity {
  area: string | null;
}

/** The device, the way its own page shows it. */
export interface XrayFocusDevice extends XrayAreaDevice {
  /** Its area, null for no room. */
  area: string | null;
  /** Its main entities in the same area as the device. */
  entities: XrayAreaEntity[];
  /** Its main entities placed in another area. */
  entities_elsewhere: XrayFocusEntityElsewhere[];
  /** The rest: settings, diagnostics, hidden and disabled ones, counted. */
  entities_not_shown: number;
  unavailable_since: XrayUnavailableSince | null;
}

/** Another device the focus names: its row, its area and since when. */
export interface XrayFocusOther extends XrayDevice {
  area: string | null;
  unavailable_since: XrayUnavailableSince | null;
}

/**
 * A step of the way home: `from` connects through, is part of, or is the
 * same thing as `to`, and the room `to` is in. A `same_thing` step is where
 * the chain changes network.
 */
export interface XrayFocusStep {
  kind: XrayLinkKind;
  from: string;
  to: string;
  area: XrayFocusArea | null;
  floor: XrayFocusFloor | null;
  /** `to` is in the room of its twin, without one of its own. */
  area_inherited: boolean;
  /** `to` is in the room of the device it is a part of, without one of its own. */
  area_from_whole: boolean;
}

/**
 * When a link was measured. `exact` false means "at least this old": it was
 * measured at `at` or before. `at` is null when nobody knows.
 */
export interface XrayMeasured {
  /** An ISO 8601 moment, or null when nobody knows. */
  at: string | null;
  exact: boolean;
}

/**
 * How strong a link is, in words. `none`: the last message did not get
 * there. Null: there is no reading, which is never "fine".
 */
export type XrayLinkStrength = "strong" | "medium" | "weak" | "none" | null;

/**
 * A real link between two nodes of a network, the way the network knows it.
 * `to` is the end nearer Home Assistant. See `Link` in
 * `custom_components/spook/xray/links/link.py`.
 */
export interface XrayRealLink {
  /** The device of each node, null when Home Assistant has none for it. */
  from: string | null;
  to: string | null;
  /** The address of each node in its own network. */
  from_node: string;
  to_node: string;
  /** What the network calls a node without a device, when it says. */
  from_name?: string | null;
  to_name?: string | null;
  protocol: string;
  /** The integration it was read from, like zha. */
  source: string;
  entry_id: string;
  /** The route `from` takes home. Without, the two only hear each other. */
  uses: boolean;
  /**
   * How the network knows: `route_table`, `child`, or `hearing`, worked out
   * from who hears whom, which for a route is the likely one. More may come.
   */
  known_from: string;
  strength: XrayLinkStrength;
  value: number | null;
  unit: string | null;
  /** Which end measured the number. */
  heard_by: string | null;
  measured: XrayMeasured;
  /** `to` is Home Assistant's own radio, like the Zigbee coordinator. */
  to_home: boolean;
  /** `from` sleeps: what is known of it is as old as its last word. */
  sleeps: boolean;
  /** The device whose route this is, when the network says. */
  route_for?: string | null;
  /**
   * The devices whose way home goes over it, its own first, one per
   * physical thing. Only `spook/xray/links` says it.
   */
  behind?: string[];
}

/** A network X-ray reads, and why it could not, when it could not. */
export interface XrayLinkSource {
  protocol: string;
  integration: string;
  entry_id: string;
  title: string;
  /** `not_loaded` or `could_not_read`, null when it was read. More may come. */
  problem: string | null;
  /**
   * The devices of it that only listen, like an RTS blind: its network
   * sends to them and hears nothing back. No signal is how they work.
   */
  listen_only: string[];
}

/** The devices that connect through it, in one room. */
export interface XrayFocusBehind {
  /** Null for the ones in no room yet, which come last. */
  area: XrayFocusArea | null;
  floor: XrayFocusFloor | null;
  /** By name. */
  devices: string[];
}

export interface XrayFocus {
  entity: XrayFocusEntity | null;
  /** Null for an entity without a device. */
  device: XrayFocusDevice | null;
  /** Where the thing is: the entity's area when it was asked for one. */
  area: XrayFocusArea | null;
  floor: XrayFocusFloor | null;
  /** From the device up to the hub it all ends at. Empty for none. */
  way_home: XrayFocusStep[];
  /**
   * The real route, hop by hop, from the device (a twin, or the device it is
   * part of) toward Home Assistant, as its network knows it. Empty for none.
   */
  route: XrayRealLink[];
  /** Whether that route reaches Home Assistant. */
  route_known: boolean;
  /**
   * When its last message did not arrive and there is no route: the way it
   * was tried, hop by hop. Never the way in use. Empty otherwise.
   */
  route_tried: XrayRealLink[];
  /** Every real link of the device: the route and what it only hears. */
  links: XrayRealLink[];
  /**
   * How well its last messages arrived, for a network that says no route,
   * like a Hue Bridge that says whether it reaches it.
   */
  signals: XraySignal[];
  /**
   * The networks of the device X-ray reads. Empty when it reads none: there
   * is no route to look for.
   */
  route_sources: XrayLinkSource[];
  /**
   * Whether it only listens, like an RTS blind: its network sends to it
   * and hears nothing back. No signal is then how it works.
   */
  listen_only: boolean;
  /** What connects through it, by room. */
  behind: XrayFocusBehind[];
  /** Its child devices, by name. */
  parts: string[];
  /** Every other device named above, once, by ID. */
  others: Record<string, XrayFocusOther>;
  /** Paths in Home Assistant: the device's page, the entities' settings. */
  pages: {
    device: string | null;
    entities: Record<string, string>;
  };
}

/** What to focus on: a device, or an entity. */
export type XrayFocusOn = { device_id: string } | { entity_id: string };

export const xrayFocus = (
  hass: HomeAssistant,
  on: XrayFocusOn,
): Promise<XrayFocus> =>
  callSpookCommand<XrayFocus>(hass, "spook/xray/focus", { ...on });
