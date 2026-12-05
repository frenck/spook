/**
 * `recorder/statistics_during_period`: Home Assistant's own long-term
 * statistics, the ones its history graphs and energy dashboard draw. Not
 * one of Spook's commands: Core answers it, for anybody logged in.
 *
 * Asked for one power sensor, by the hour, in W: what it averaged in each
 * hour, and the highest it measured in it.
 */
import type { HomeAssistant } from "../hass";

/** One hour of a power sensor's statistics. */
export interface PowerHour {
  /** When the hour starts, in milliseconds since the epoch. */
  start: number;
  /** What it averaged in that hour, in W. */
  mean: number | null;
  /** The highest it measured in that hour, in W. */
  max: number | null;
}

/** The hours of each statistic asked, by its ID. Missing: none at all. */
export type PowerHours = Record<string, PowerHour[] | undefined>;

/** Ask the hours of power sensors since `start`, in W. */
export const fetchPowerHours = (
  hass: Pick<HomeAssistant, "callWS">,
  statisticIds: readonly string[],
  start: Date,
): Promise<PowerHours> =>
  hass.callWS<PowerHours>({
    type: "recorder/statistics_during_period",
    start_time: start.toISOString(),
    statistic_ids: [...statisticIds],
    period: "hour",
    types: ["mean", "max"],
    units: { power: "W" },
  });
