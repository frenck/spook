/**
 * `spook/xray/focus`: one thing in X-ray, and everything it hangs together
 * with. A device, or an entity with its device: where it is, its way home,
 * what connects through it, its parts and its twins. Administrators only,
 * like the overview.
 *
 * A device or an entity that does not exist fails with `not_found`. There
 * is no subscription of its own: ask again on a tick of
 * `spook/xray/subscribe`. See `async_focus` in
 * `custom_components/spook/xray.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { XrayAreaDevice, XrayAreaEntity, XrayLinkKind } from "./xray-area";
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
