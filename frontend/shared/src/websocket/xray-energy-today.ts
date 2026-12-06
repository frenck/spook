/**
 * `spook/xray/energy_today`: the energy used since midnight, in kWh, from
 * the recorder's statistics. Administrators only, like the rest of X-ray.
 *
 * The recorder compiles every five minutes: ask again every five minutes,
 * and on a tick of `spook/xray/subscribe` that says `energy`. Null is not
 * known, never 0 kWh. See
 * `custom_components/spook/ectoplasms/homeassistant/websocket/xray_energy_today.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** What the meters in one room place, by its area, null for no room yet. */
export interface XrayEnergyRoom {
  area: string | null;
  value: number | null;
  /** A meter there has no number: the value is a lower bound. */
  at_least: boolean;
  /** The parts of a meter there measured more than it did. */
  parts_over: boolean;
}

export interface XrayEnergyToday {
  set_up: boolean;
  /** False when the recorder could not answer: then every number is null. */
  statistics: boolean;
  /** Local midnight, ISO 8601. */
  since: string;
  /** The end of the last statistics compiled, null when none are yet. */
  until: string | null;
  /** What the home used, the energy dashboard's way, null when not known. */
  home: number | null;
  /** The statistics of the sources without a row today, counted as 0. */
  home_missing: string[];
  placed: number | null;
  placed_at_least: boolean;
  not_placed: number | null;
  /** The meters place more than the home used. */
  over: boolean;
  /** By energy statistic. */
  meters: Record<
    string,
    { kwh: number | null; rest: number | null; parts_over: boolean }
  >;
  areas: XrayEnergyRoom[];
  /** By device: what its meters measured in all. */
  /**
   * What each device used, by what the settings count. `name` is the one
   * the settings give it, when one named meter counts it.
   */
  devices: Record<
    string,
    { kwh: number | null; at_least: boolean; name?: string | null }
  >;
  /** Energy sensors the settings do not name, by entity: shown, never added up. */
  sensors: Record<string, number | null>;
  /**
   * What is always on (`spook/xray/always_on`) times the hours since
   * midnight, kWh. Null when the home has no always-on number, or the
   * week is not read yet.
   */
  always_on_kwh: number | null;
}

export const fetchXrayEnergyToday = (
  hass: HomeAssistant,
): Promise<XrayEnergyToday> =>
  callSpookCommand<XrayEnergyToday>(hass, "spook/xray/energy_today");
