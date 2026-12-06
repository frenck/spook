/**
 * `spook/xray/always_on`: what the home, each room and each device never
 * goes below, from a week of hourly statistics. Administrators only, like
 * the rest of X-ray.
 *
 * Always on is the median of the lowest hour of each of the last seven
 * full local days. Only what the energy settings count, each meter once.
 * The recorder is asked once a day: ask again on a tick of
 * `spook/xray/subscribe` that says `energy`, never on a timer. See
 * `custom_components/spook/ectoplasms/homeassistant/websocket/xray_always_on.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** Why there is no number. Forever once shipped: the panel says each in words. */
export type XrayAlwaysOnReason =
  | "no_settings"
  | "no_statistics"
  | "too_new"
  | "gaps"
  | "unsteady"
  | "coarse"
  | "goes_down"
  | "home_parts_missing";

/** What is always on, of the home, a room or a device, or why that is not known. */
export interface XrayAlwaysOnAnswer {
  /** W; null with a reason. */
  watts: number | null;
  /** The watts times 24 hours, in kWh. */
  kwh_a_day: number | null;
  /** The lowest hour of each of `days`, null for a day that did not count. */
  lows: (number | null)[];
  reason: XrayAlwaysOnReason | null;
  /** The date it can tell, ISO 8601, for `too_new` only. */
  from: string | null;
}

export interface XrayAlwaysOnRoom extends XrayAlwaysOnAnswer {
  /** Null for no room yet. */
  area: string | null;
  /** A counted meter in it has no number this week: a part is missing. */
  part_missing: boolean;
}

export interface XrayAlwaysOnDevice extends XrayAlwaysOnAnswer {
  /** The device it stands for: twins are one. */
  device: string;
  area: string | null;
  /** Somebody said it is meant to be on, or Spook skips it. */
  meant_on: boolean;
  /** Its number is PowerCalc's estimate, by the energy statistics counted. */
  estimated: boolean;
}

/** A counted meter with no number this week. */
export interface XrayAlwaysOnWithout {
  device: string | null;
  /** Its energy statistic. */
  statistic: string;
  reason: XrayAlwaysOnReason | null;
}

export interface XrayAlwaysOn {
  set_up: boolean;
  /** False when the recorder could not answer: every reason says so. */
  statistics: boolean;
  /** The seven local days, oldest first, ISO 8601. */
  days: string[];
  home: XrayAlwaysOnAnswer;
  /** The statistics of the sources without a row in some hours. */
  home_missing: string[];
  /** What the meters at the top place, W, worked out over their sum. */
  placed: number | null;
  /**
   * The home minus what is placed, never below 0: two medians, not a rest
   * worked out hour by hour.
   */
  not_placed: number | null;
  /**
   * A counted meter has no number this week. Not a bound either way: that
   * meter can change which days are full, and with them both medians.
   */
  part_missing: boolean;
  without_number: XrayAlwaysOnWithout[];
  /** Biggest first; one without a number after. */
  rooms: XrayAlwaysOnRoom[];
  /** Biggest first, then the ones meant to be on. */
  devices: XrayAlwaysOnDevice[];
}

export const fetchXrayAlwaysOn = (hass: HomeAssistant): Promise<XrayAlwaysOn> =>
  callSpookCommand<XrayAlwaysOn>(hass, "spook/xray/always_on");
