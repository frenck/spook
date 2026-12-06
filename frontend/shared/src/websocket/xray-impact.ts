/**
 * `spook/xray/impact`: who uses one device, and what goes with it when it
 * goes. Administrators only, like the rest of X-ray.
 *
 * A device is the physical thing: it and its twins. Ask again on a tick of
 * `spook/xray/subscribe` that says `usages`, or a change to devices or
 * entities. See
 * `custom_components/spook/ectoplasms/homeassistant/websocket/xray_impact.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";
import type { XrayNotRead, XrayPlaceKind } from "./xray-usage-counts";

/** What a place does with what it names, in the order Spook says them. */
export const XRAY_ROLES = ["starts", "checks", "does", "shows"] as const;

export type XrayRole = (typeof XRAY_ROLES)[number];

/** Why a place is not working right now, null when it is. */
export type XrayPlaceOff = "switched_off" | "failed_to_load" | "disabled";

/** An area, floor or label a place reaches the device through. */
export interface XrayImpactThrough {
  kind: "area" | "floor" | "label";
  id: string;
  name: string;
}

/** One place that uses the device. */
export interface XrayImpactPlace {
  id: string;
  name: string;
  /** Where to change it in Home Assistant, when there is such a page. */
  edit_url: string | null;
  off: XrayPlaceOff | null;
  /** The blueprint it was made from. */
  blueprint: string | null;
  /** Whether it names the device itself. */
  device: boolean;
  /** Which of its entities it names. */
  entities: string[];
  through: XrayImpactThrough[];
  /** Why part of it is worked out only when it runs. */
  unsure: string[];
  /** What it does with the device. Empty when that is not told. */
  roles: XrayRole[];
}

export type XrayImpactUses = Record<XrayPlaceKind, XrayImpactPlace[]>;

export interface XrayImpact {
  thing: { device_id: string | null; entity_id: string | null };
  /** It and its twins. */
  devices: string[];
  uses: XrayImpactUses;
  not_read: XrayNotRead;
}

export const fetchXrayImpact = (
  hass: HomeAssistant,
  deviceId: string,
): Promise<XrayImpact> =>
  callSpookCommand<XrayImpact>(hass, "spook/xray/impact", {
    device_id: deviceId,
  });
