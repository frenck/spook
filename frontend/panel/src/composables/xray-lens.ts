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
  USES_ICON,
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
  /**
   * Has a page for one room. Inside a room, the switch offers only these:
   * another lens would show a room it does not look at.
   */
  room: boolean;
  /** Has a page for one device, the same way. */
  device: boolean;
  /** Has a page for one automation or script, the same way. */
  place: boolean;
}

/** Every lens, in the order of the switch. */
export const LENSES: readonly XrayLensItem[] = [
  // Rooms on one device is its walk home, with what measures it and its
  // route: the page the other lenses have no device page of their own for.
  {
    lens: "rooms",
    icon: "i-mdi-floor-plan",
    live: true,
    room: true,
    device: true,
    place: false,
  },
  // No page for one room yet: inside a room the switch offers Rooms.
  // The only lens with a page for one automation or script: what it reaches.
  {
    lens: "who_uses",
    icon: USES_ICON,
    live: true,
    room: false,
    device: true,
    place: true,
  },
  // A device under Problems is its walk home with what wants a look on
  // top: the way back keeps the lens.
  {
    lens: "problems",
    icon: DEVICES_ALERT_ICON,
    live: true,
    room: true,
    device: true,
    place: false,
  },
  {
    lens: "connections",
    icon: MESH_NETWORK_ICON,
    live: true,
    room: true,
    device: false,
    place: false,
  },
  {
    lens: "energy",
    icon: ENERGY_MONITOR_ICON,
    live: true,
    room: true,
    device: false,
    place: false,
  },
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

/** A page of one thing, where only the lenses with a page for it are offered. */
export type XrayLensPage = "room" | "device" | "place";

/**
 * The lens a room or a device is shown in: the one in the address when it
 * has a page for one, else Rooms. The address keeps the lens, so the way
 * back to the whole home still opens it.
 */
export const useXrayPageLens = (page: XrayLensPage): ComputedRef<XrayLens> => {
  const lens = useXrayLens();
  return computed(() =>
    LENSES.some((item) => item.lens === lens.value && item[page])
      ? lens.value
      : FIRST_LENS,
  );
};

export const useXrayRoomLens = (): ComputedRef<XrayLens> =>
  useXrayPageLens("room");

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
