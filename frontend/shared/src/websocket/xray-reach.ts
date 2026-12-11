/**
 * `spook/xray/reach`: everything one automation or script touches, and the
 * hubs those lean on. Administrators only, like the rest of X-ray.
 *
 * Only automations and scripts: anything else, or one that is gone or not
 * loaded, is not found. Ask again on a tick of `spook/xray/subscribe` that
 * says `usages`, or a change to devices or entities. See
 * `custom_components/spook/ectoplasms/homeassistant/websocket/xray_reach.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { XrayPlaceOff } from "./xray-impact";
import type { XrayGoneKind } from "./xray-problems";
import type { XrayNotRead } from "./xray-usage-counts";

/** What a place does with what it touches. None when that is not told. */
export type XrayReachRole = "starts" | "checks" | "does";

export interface XrayReachPlace {
  kind: "automation" | "script";
  /** Its entity ID. */
  id: string;
  name: string;
  /** Where to change it in Home Assistant. */
  edit_url: string | null;
  off: XrayPlaceOff | null;
  /** The blueprint it was made from. */
  blueprint: string | null;
  /** Why part of it is worked out only when it runs. */
  unsure: string[];
}

/** An entity it names. */
export interface XrayReachEntity {
  entity_id: string;
  /** The device it belongs to, by the device that stands for its twins. */
  device: string | null;
  area: string | null;
  /** Whether it is there at all: a place can name one that is gone. */
  known: boolean;
  /** The icon somebody gave it in Home Assistant. */
  icon: string | null;
  roles: XrayReachRole[];
}

/** A device it touches. */
export interface XrayReachDevice {
  /**
   * How it is reached: `device`, `entity`, or the area, floor or label it
   * is reached through, like `area:kitchen`.
   */
  how: string[];
  roles: XrayReachRole[];
  /** The hubs it connects through on its way home, nearest first. */
  hubs: string[];
}

/** An area, floor or label it names. */
export interface XrayReachWay {
  kind: "area" | "floor" | "label";
  id: string;
  roles: XrayReachRole[];
}

/** A script it calls, as its configuration names it. */
export interface XrayReachCall {
  id: string;
  /** Null for a script that is gone. */
  name: string | null;
  known: boolean;
}

/**
 * Something it names that is gone, by the value as its configuration
 * writes it. A gone script it calls is an entity.
 */
export interface XrayReachGone {
  kind: XrayGoneKind;
  id: string;
  roles: XrayReachRole[];
}

export interface XrayReach {
  place: XrayReachPlace;
  entities: XrayReachEntity[];
  /** By device ID. */
  devices: Record<string, XrayReachDevice>;
  ways: XrayReachWay[];
  calls: XrayReachCall[];
  /** What it names that is gone, every kind in one place. */
  gone_named: XrayReachGone[];
  /** The hubs what it touches connects through, with how many lean on each. */
  hubs: Record<string, number>;
  not_read: XrayNotRead;
}

export const fetchXrayReach = (
  hass: HomeAssistant,
  place: string,
): Promise<XrayReach> =>
  callSpookCommand<XrayReach>(hass, "spook/xray/reach", { place });
