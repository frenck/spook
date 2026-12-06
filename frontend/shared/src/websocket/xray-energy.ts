/**
 * `spook/xray/energy`: what measures power and energy in the home, where,
 * and how the energy settings count it. Administrators only, like the rest
 * of X-ray.
 *
 * No values: what a sensor measures now is its state, which the page has
 * already. Ask again on a tick of `spook/xray/subscribe` that says
 * `energy`; it never ticks for a value that changed. See
 * `custom_components/spook/ectoplasms/homeassistant/websocket/xray_energy.py`.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** Where the energy of the home comes from, never part of a room. */
export interface XrayEnergySource {
  type: "grid" | "solar" | "battery" | "home";
  name: string | null;
  /** Its power sensor: from the grid is positive, a battery discharging is. */
  power: string | null;
  /**
   * A battery measured per direction: a power sensor per flow, by the name
   * the energy dashboard gives it, like `battery_to_home`.
   */
  power_flows: Record<string, string>;
  /** Its energy statistics, by the part each plays, like `from_grid`. */
  energy: Record<string, string>;
  device: string | null;
  area: string | null;
}

/** An individual device of the energy settings, each once. */
export interface XrayEnergyMeter {
  /** Its energy statistic, which is how the energy settings know it. */
  energy: string;
  power: string | null;
  name: string | null;
  /** The meter the energy settings say it is part of. */
  included_in: string | null;
  /** No power: right now it counts inside its parent, today in its own room. */
  energy_only: boolean;
  /** The power sensors of its parts right now: its rest is its power minus theirs. */
  minus_now: string[];
  device: string | null;
  area: string | null;
}

/** A power or energy sensor of the home, in the settings or not. */
export interface XrayEnergySensor {
  entity_id: string;
  kind: "power" | "energy";
  device: string | null;
  area: string | null;
  /** The power or energy of a meter: added up. Else shown, never added up. */
  counted: boolean;
  /** The power or energy of a source, like the grid. Never a room's. */
  source: boolean;
  /** The recorder keeps statistics of it. */
  statistics: boolean;
  /** PowerCalc's: a number it works out, never one a meter measured. */
  estimated: boolean;
}

export interface XrayEnergyDevice {
  /** The power sensors the settings count, or else all of them. */
  its_power: string[];
  energy: string[];
}

export interface XrayEnergy {
  /** The energy settings hold a source or a meter. Nothing adds up without. */
  set_up: boolean;
  sources: XrayEnergySource[];
  meters: XrayEnergyMeter[];
  sensors: XrayEnergySensor[];
  /** By device ID. */
  devices: Record<string, XrayEnergyDevice>;
}

export const fetchXrayEnergy = (hass: HomeAssistant): Promise<XrayEnergy> =>
  callSpookCommand<XrayEnergy>(hass, "spook/xray/energy");
