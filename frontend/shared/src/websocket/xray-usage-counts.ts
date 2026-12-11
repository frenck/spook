/**
 * `spook/xray/usage_counts`: how many places use each physical thing,
 * each area and each floor of the home. Administrators only, like the rest of X-ray.
 *
 * A place is an automation, script, scene, group, helper, template or
 * dashboard. A thing, area or floor nothing uses is left out: that is not the same
 * as unused, `not_read` says what was not read. Ask again on a tick of
 * `spook/xray/subscribe` that says `usages`. See
 * `custom_components/spook/ectoplasms/homeassistant/websocket/xray_usage_counts.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** The kinds of place, in the order Spook says them. */
export const XRAY_PLACE_KINDS = [
  "automation",
  "script",
  "scene",
  "group",
  "helper",
  "template",
  "dashboard",
] as const;

export type XrayPlaceKind = (typeof XRAY_PLACE_KINDS)[number];

/** How many places there are of each kind: only the kinds that occur. */
export type XrayPlaceKinds = Partial<Record<XrayPlaceKind, number>>;

export interface XrayUsageCount {
  /**
   * For a thing: places that name it or one of its entities. For an area or
   * floor: places that name something in it, an entity by the room it is in
   * itself.
   */
  direct: number;
  /**
   * Places that only reach it through an area, floor or label. A place that
   * names the area or floor itself is through, unless it also names
   * something in it.
   */
  through: number;
  /** Direct and through together, by kind. */
  kinds: XrayPlaceKinds;
}

/** A place that works out part of what it uses only when it runs. */
export interface XrayUnsurePlace {
  kind: XrayPlaceKind;
  id: string;
  name: string;
  /** Why, like `template`. */
  unsure: string[];
}

/** What was not read, so a count that is not there may be one not read. */
export interface XrayNotRead {
  dashboards_not_loaded: string[];
  dashboards_drawn_by_home_assistant: string[];
  /** The automations and scripts disabled, by domain: not loaded, not read. */
  disabled: Record<string, number>;
  unsure: XrayUnsurePlace[];
  /** Only these are read for a device by its ID. */
  devices_read_in: string[];
  yaml_template_entities_read_for: string[];
}

/** The places that lean on a hub through what is behind it. */
export interface XrayBehindCount {
  places: number;
  /** How many of those are of each kind. */
  kinds: XrayPlaceKinds;
}

export interface XrayUsageCounts {
  /** By the device that stands for each physical thing, like the overview. */
  things: Record<string, XrayUsageCount>;
  /** By area. */
  areas: Record<string, XrayUsageCount>;
  /**
   * By floor: the places of its areas together, each once, and what names
   * the floor itself. Never its rooms added up, and the floors never add
   * up to the home: a place can use things on more than one.
   */
  floors: Record<string, XrayUsageCount>;
  /**
   * By hub, by the device that stands for it: the places that lean on it
   * for sure through what is behind it in its own network. Never added to
   * its count in `things`: a hub nothing names is still found nowhere. A
   * hub nothing leans on that way is not in it.
   */
  behind: Record<string, XrayBehindCount>;
  /** How many places there are in all. */
  places: number;
  /** The places of the whole home, by kind. */
  kinds: XrayPlaceKinds;
  not_read: XrayNotRead;
}

export const fetchXrayUsageCounts = (
  hass: HomeAssistant,
): Promise<XrayUsageCounts> =>
  callSpookCommand<XrayUsageCounts>(hass, "spook/xray/usage_counts");
