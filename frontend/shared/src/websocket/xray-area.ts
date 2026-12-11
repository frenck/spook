/**
 * `spook/xray/area`: one area in X-ray. Its devices with their main
 * entities, the entities placed in it without their device, and the links
 * that leave it. Administrators only, like the overview.
 *
 * An `area_id` of null is the devices in no room yet. An area that does not
 * exist fails with `not_found`. The states are read when asked: ask again
 * when a tick of `spook/xray/subscribe` names the area. See `async_area` in
 * `custom_components/spook/xray/model.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { XrayDevice } from "./xray-overview";

/** How a device links to another. */
export type XrayLinkKind = "through" | "part_of" | "same_thing";

/** An entity, the way an area shows it. */
export interface XrayAreaEntity {
  entity_id: string;
  /** Its name as it is now, or its ID when it has no state. */
  name: string;
  domain: string;
  /** The icon somebody gave it in Home Assistant, null for none. */
  icon: string | null;
}

/** A device of the area: the row of the overview, and a little more. */
export interface XrayAreaDevice extends XrayDevice {
  manufacturer: string | null;
  model: string | null;
  /**
   * Its main entities: enabled, not hidden, no setting or diagnostic, and
   * in the same area as the device.
   */
  entities: XrayAreaEntity[];
}

/**
 * A link between a device of the area and one elsewhere. It goes from a
 * device to the one it connects through, is part of, or is the same thing
 * as.
 */
export interface XrayLink {
  kind: XrayLinkKind;
  from: string;
  to: string;
  /** Which end is not in the area: `from` or `to`. */
  outside: string;
  /** The area of the end that is not in it, null for no room. */
  outside_area: string | null;
}

/** Enough of a device at the other end of a link to name it. */
export interface XrayOther {
  name: string;
  /** Its area, null for no room. */
  area: string | null;
}

export interface XrayArea {
  /** The area itself, null for the devices in no room yet. */
  area: {
    id: string;
    name: string;
    floor: string | null;
    icon: string | null;
  } | null;
  /** By name. Services and twins included. */
  devices: XrayAreaDevice[];
  /**
   * Entities in the area while their device is elsewhere, or without a
   * device at all, like a helper.
   */
  entities: XrayAreaEntity[];
  /** The links that leave the area. A link inside it is not in here. */
  links: XrayLink[];
  /** The devices at the other end of the links, by ID. */
  others: Record<string, XrayOther>;
}

export const xrayArea = (
  hass: HomeAssistant,
  areaId: string | null,
): Promise<XrayArea> =>
  callSpookCommand<XrayArea>(hass, "spook/xray/area", { area_id: areaId });
