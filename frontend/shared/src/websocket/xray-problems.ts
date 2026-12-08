/**
 * `spook/xray/problems`: what wants a look in X-ray. The devices that are
 * not reachable or run low on battery, the way Rooms marks them, and the
 * open repairs, Spook's and Home Assistant's own, in the rooms they are
 * about. Ignored repairs are skipped. Administrators only, like the rest
 * of X-ray.
 *
 * Without a floor or an area: the whole home, no room yet and what is not
 * in the house included. An `area_id` of null is no room yet. A floor or
 * area that does not exist fails with `not_found`. Ask again on a tick of
 * `spook/xray/subscribe` that says `problems`, `states` or `usages`. See
 * `custom_components/spook/xray/problems.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** Why a device wants a look: the mark Rooms gives it. */
export type XrayProblemMark = "unreachable" | "low";

/** Why a repair sits where it sits, null when it sits nowhere in the house. */
export type XrayPlacedBy = "owner" | "named" | null;

/** One room, or no room yet. */
export interface XrayProblemPlace {
  /** Null for no room yet. */
  area: string | null;
  floor: string | null;
  /** The things here that are a problem, by the ID of their leader. */
  devices: string[];
  /** The things here that are not. */
  fine: number;
  total: number;
  /** The repairs that sit here, by key. */
  repairs: string[];
}

/** A thing that is a problem, with every reason it is one. */
export interface XrayProblemDevice {
  name: string;
  area: string | null;
  mark: XrayProblemMark;
  /** Since when it is not reachable. `exact` false: at least since then. */
  unreachable: { at: string | null; exact: boolean } | null;
  /** Which entity says its battery is low, and how. */
  low: {
    entity_id: string;
    /** Null when a low sensor said it, not a level. */
    level: number | null;
    said_by: "low_sensor" | "level";
  } | null;
  /** Runs on a battery: asleep or gone, I can not tell which. */
  on_battery: boolean;
  /** The repairs that name it, by key. */
  repairs: string[];
}

/** What a gone thing was. */
export type XrayGoneKind = "entity" | "device" | "area" | "floor" | "label";

export interface XrayProblemRepair {
  domain: string;
  issue_id: string;
  /** One of Spook's own. */
  spook: boolean;
  issue_domain: string | null;
  severity: string;
  translation_key: string | null;
  placeholders: Record<string, string>;
  created: string;
  placed_by: XrayPlacedBy;
  /** What one of Spook's repairs is about, the way it noted it. */
  owner: { kind: string; id: string } | null;
  /** What it names that the house has. */
  names: string[];
  /** What it names that is gone. Places nothing. */
  gone: string[];
  /**
   * What each of `gone` was, by the way its owner names it. Null when that
   * cannot be told: say nothing about what it was then.
   */
  gone_kinds: Record<string, XrayGoneKind | null>;
  /** The things it names, by the ID of their leader. */
  devices: string[];
  /** Where it sits, null for no room yet. */
  areas: (string | null)[];
  floors: string[];
  /** Home Assistant's repairs page: it opens no single repair by address. */
  link: string;
}

export interface XrayProblems {
  /** The level a battery is low at, and where that comes from. */
  low_at: { level: number; from: "spook_settings" };
  counts: {
    devices: number;
    unreachable: number;
    low: number;
    /** A repair in three rooms is one repair. */
    repairs: number;
    not_in_house: number;
  };
  places: XrayProblemPlace[];
  /** By the ID of the thing's leader. */
  devices: Record<string, XrayProblemDevice>;
  /** By key: the integration and the issue ID. */
  repairs: Record<string, XrayProblemRepair>;
  /**
   * The repairs that sit nowhere in the house, by integration. The whole
   * home only: a floor or a room leaves them out, they sit in neither.
   */
  not_in_house: { domain: string; repairs: string[] }[];
}

/** What to ask about: the whole home, a floor, or a room. Never both. */
export type XrayProblemsScope =
  | Record<string, never>
  | { floor_id: string; area_id?: never }
  | { area_id: string | null; floor_id?: never };

export const xrayProblems = (
  hass: HomeAssistant,
  scope: XrayProblemsScope = {},
): Promise<XrayProblems> =>
  callSpookCommand<XrayProblems>(hass, "spook/xray/problems", scope);
