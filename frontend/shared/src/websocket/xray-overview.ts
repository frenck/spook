/**
 * `spook/xray/overview`: the whole home in X-ray. Floors, areas, a row per
 * device, and counts. Administrators only: how a home hangs together says a
 * lot about it.
 *
 * Floors come top down by their level, so the first floor is the top of the
 * house. With a level missing they come in Home Assistant's own order, which
 * `position` always says. Areas come in the order the user put them in. The
 * states are read when asked: ask again on every tick of
 * `spook/xray/subscribe`. See `custom_components/spook/xray/model.py`.
 *
 * Each floor and area says whether it is outside, like the garden or the
 * shed: what somebody marked with `spook/places/update`. Marking one ticks
 * `floors` or `areas`, so the answer is followed live like the rest. See
 * `custom_components/spook/house/outside.py` for the rule.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** What a device is, in X-ray. A hub has devices that connect through it. */
export type XrayKind = "device" | "hub" | "service";

/** What a device is doing, summed up from its entities right now. */
export type XrayState = "ok" | "disabled" | "unavailable";

/**
 * Why an area is outside: marked itself, or by the floor it is on, which
 * marks all its areas.
 */
export type XrayOutsideFrom = "area" | "floor";

export interface XrayFloor {
  id: string;
  name: string;
  level: number | null;
  icon: string | null;
  /** Whether somebody marked the floor as outside. */
  outside: boolean;
  /** Its place in Home Assistant's own order, from 0. A list keeps that one. */
  position: number;
  /** Its areas by ID, in the order of the user. */
  areas: string[];
}

export interface XrayArea {
  id: string;
  name: string;
  /** The floor it is on, null for none. */
  floor: string | null;
  icon: string | null;
  /** Whether it is outside, marked itself or by its floor. */
  outside: boolean;
  /** Why it is outside, null while it is not. */
  outside_from: XrayOutsideFrom | null;
  /** Its devices by ID, by name. Services and twins included. */
  devices: string[];
}

export interface XrayDevice {
  id: string;
  name: string;
  kind: XrayKind;
  /** The domain of the integration it belongs to. */
  integration: string | null;
  /** The device it connects through, like a Zigbee coordinator. */
  hub: string | null;
  /** The device it is a part of, for a child device. */
  part_of: string | null;
  /** The other devices that are the same physical thing. */
  same_as: string[];
  state: XrayState;
  /** How full its emptiest battery is, in percent, when it says. */
  battery: number | null;
  /** What it is, by its main entities, like `light` for a lamp. */
  domain: string | null;
  /** For a sensor, what it senses, like `motion`. */
  device_class?: string | null;
  /**
   * The icon somebody gave its main entities of that domain in Home
   * Assistant, when they all have the same one, like `mdi:lamp`. Null for
   * none. Whether it can be drawn is for the panel to say.
   */
  icon: string | null;
  /** The name of the integration, the way Home Assistant shows it. */
  integration_name: string | null;
  /** Whether its battery is low, by the level Spook counts as low. */
  battery_low: boolean;
  /**
   * In the area of a device that is the same thing, while Home Assistant
   * has it in no area.
   */
  area_inherited: boolean;
  /**
   * In the area of the device it is a part of, while Home Assistant has it
   * in no area of its own.
   */
  area_from_whole: boolean;
  /**
   * The device that stands for the physical thing, when it is not this one:
   * null on that device, and on a device without twins.
   */
  twin_of: string | null;
}

export interface XrayCounts {
  floors: number;
  areas: number;
  devices: number;
  entities: number;
  hubs: number;
  no_room: number;
  services: number;
  unavailable: number;
  disabled: number;
  /** Devices that are one physical thing, counted once. Services too. */
  things: number;
}

export interface XrayOverview {
  floors: XrayFloor[];
  areas: XrayArea[];
  devices: XrayDevice[];
  /** The devices in no room yet, by ID. Services are not in it. */
  no_room: string[];
  /** The services in no room, like a weather forecast, by ID. */
  services: string[];
  counts: XrayCounts;
}

export const fetchXrayOverview = (hass: HomeAssistant): Promise<XrayOverview> =>
  callSpookCommand<XrayOverview>(hass, "spook/xray/overview");
