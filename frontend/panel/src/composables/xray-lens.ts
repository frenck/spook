/**
 * Which lens X-ray looks at the home through: Rooms, Who uses it, Problems,
 * Connections or Energy. Each answers its own question about the same home.
 *
 * The address says which, so a link opens the lens it was made in, and
 * back goes back to it. Without one, Rooms: the home as it is. Not kept in
 * the browser, unlike the view: Rooms is where X-ray starts.
 *
 * A lens that is not built yet is not offered: it is in the list, so the
 * switch has its place for it, and nothing else knows it.
 */
import { computed, type ComputedRef } from "vue";
import { useRoute, type LocationQuery } from "vue-router";
import {
  DEVICES_ALERT_ICON,
  ENERGY_MONITOR_ICON,
  MESH_NETWORK_ICON,
  type Icon,
} from "../spook-icons";

export type XrayLens =
  "rooms" | "who_uses" | "problems" | "connections" | "energy";

export interface XrayLensItem {
  lens: XrayLens;
  /** Spook's own where the set has one: it never repeats a Material Design Icon. */
  icon: Icon;
  /** Built, and offered in the switch. */
  live: boolean;
}

/** Every lens, in the order of the switch. */
export const LENSES: readonly XrayLensItem[] = [
  { lens: "rooms", icon: "i-mdi-floor-plan", live: true },
  { lens: "who_uses", icon: "i-mdi-robot-outline", live: false },
  { lens: "problems", icon: DEVICES_ALERT_ICON, live: false },
  { lens: "connections", icon: MESH_NETWORK_ICON, live: true },
  { lens: "energy", icon: ENERGY_MONITOR_ICON, live: true },
];

/** The lens without one in the address. */
export const FIRST_LENS: XrayLens = "rooms";

/** A lens that is offered: one that is not built yet reads as Rooms. */
export const isLiveLens = (value: unknown): value is XrayLens =>
  LENSES.some((item) => item.live && item.lens === value);

export const useXrayLens = (): ComputedRef<XrayLens> => {
  const route = useRoute();
  return computed(() => {
    const asked = route.query.lens;
    return isLiveLens(asked) ? asked : FIRST_LENS;
  });
};

/**
 * What a link inside X-ray carries along: the view and the lens it was
 * made in, and what the Energy lens looks at. So the way back, by a link
 * or a breadcrumb, opens the same.
 */
export const keptQuery = (query: LocationQuery): LocationQuery =>
  Object.fromEntries(
    (["view", "lens", "energy"] as const)
      .filter((key) => query[key])
      .map((key) => [key, query[key]!]),
  );
