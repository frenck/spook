/**
 * What measures power and energy in the home, and what it used today,
 * followed live while the Energy lens shows it. Only then: Rooms never asks
 * for either.
 *
 * `spook/xray/energy` is asked again on a tick that says `energy`: the
 * energy settings were saved, or a power or energy sensor came, went or
 * moved. Never for a value: what the home uses right now comes from the
 * states, added up in the browser (`xray-energy.ts`).
 *
 * `spook/xray/energy_today` is asked on the same ticks, and every five
 * minutes, when the recorder compiles. Only while Today shows: Now never
 * pays for statistics.
 *
 * `spook/xray/always_on` is about a week, so it only changes once a day:
 * asked on the same ticks, and every ten minutes, so a page left open
 * moves on to the new week after midnight. Only while Always on shows.
 */
import { fetchXrayAlwaysOn } from "@spook/shared/websocket/xray-always-on";
import { fetchXrayEnergy } from "@spook/shared/websocket/xray-energy";
import { fetchXrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import type { XrayTick } from "@spook/shared/websocket/xray-subscribe";
import { computed, onScopeDispose, type ComputedRef } from "vue";
import { useRoute } from "vue-router";
import type { EnergyShows, EnergyWhen } from "../xray-energy-home";
import { useXrayFollow } from "./xray-follow";

/** How often the recorder compiles statistics, so how often Today asks. */
export const TODAY_EVERY = 5 * 60_000;

/**
 * How often Always on asks again. A tick never says a new day began, and
 * the backend keeps the week of the day in memory: asking is cheap.
 */
export const ALWAYS_ON_EVERY = 10 * 60_000;

/** Whether a tick changes what measures, or how it counts. */
export const energyMatters = (tick: XrayTick): boolean =>
  tick.changed.includes("energy");

export const useXrayEnergy = () => {
  const {
    answer: energy,
    problem,
    retrying,
    retry,
  } = useXrayFollow(fetchXrayEnergy, energyMatters);

  return { energy, problem, retrying, retry };
};

export const useXrayEnergyToday = () => {
  const {
    answer: today,
    problem,
    retrying,
    retry,
    refresh,
  } = useXrayFollow(fetchXrayEnergyToday, energyMatters);

  const timer = setInterval(refresh, TODAY_EVERY);
  onScopeDispose(() => clearInterval(timer));

  return { today, problem, retrying, retry };
};

/**
 * What is always on, followed while Always on shows. Asked again on a
 * tick that says `energy`, which saying a device is meant to be on sends
 * too, and every ten minutes for the day that turns.
 */
export const useXrayAlwaysOn = () => {
  const {
    answer: alwaysOn,
    problem,
    retrying,
    retry,
    refresh,
  } = useXrayFollow(fetchXrayAlwaysOn, energyMatters);

  const timer = setInterval(refresh, ALWAYS_ON_EVERY);
  onScopeDispose(() => clearInterval(timer));

  return { alwaysOn, problem, retrying, retry, refresh };
};

/**
 * Now, Today or Always on, by the address: `energy=today`,
 * `energy=always_on`, else Now. So a link opens what it was made in, and
 * back goes back to it.
 */
export const useEnergyShows = (): ComputedRef<EnergyShows> => {
  const route = useRoute();
  return computed(() => {
    const asked = route.query.energy;
    return asked === "today" || asked === "always_on" ? asked : "now";
  });
};

/**
 * Now or Today, by the address. Always on is not one of them: what reads
 * the states or today's statistics shows Now there.
 */
export const useEnergyWhen = (): ComputedRef<EnergyWhen> => {
  const route = useRoute();
  return computed(() => (route.query.energy === "today" ? "today" : "now"));
};
