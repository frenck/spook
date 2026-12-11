/**
 * Which lens X-ray looks at the home through: Rooms, What uses it, Problems,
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
import {
  useRoute,
  type LocationQuery,
  type RouteLocationRaw,
} from "vue-router";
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
  /**
   * Has a page for one floor, at `/xray/floor/<id>?lens=<lens>`. Without,
   * a floor's name is only a name, and a floor asked through this lens is
   * shown through `FLOOR_FALLBACK`.
   *
   * Giving a lens its floor page: turn this on, and add its branch to
   * `pages/xray/floor/[floor].vue`. The names of floors then lead there on
   * their own: the rails of the whole home and the floor in where you are
   * ask `floorTo` with the lens their page shows.
   */
  floor: boolean;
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
    floor: true,
  },
  // A page for one floor and one room: inside a room each device carries
  // its mark. The only lens with a page for one automation or script:
  // what it reaches.
  {
    lens: "who_uses",
    icon: USES_ICON,
    live: true,
    room: true,
    device: true,
    place: true,
    floor: true,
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
    floor: false,
  },
  {
    lens: "connections",
    icon: MESH_NETWORK_ICON,
    live: true,
    room: true,
    device: false,
    place: false,
    floor: true,
  },
  {
    lens: "energy",
    icon: ENERGY_MONITOR_ICON,
    live: true,
    room: true,
    device: false,
    place: false,
    floor: true,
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

/** A lens with a page for one floor. */
const hasFloorPage = (lens: XrayLens): boolean =>
  LENSES.some((item) => item.live && item.floor && item.lens === lens);

/**
 * The lens a floor is shown in for a lens without a floor page: Rooms, as
 * Rooms is where X-ray starts.
 */
export const FLOOR_FALLBACK: XrayLens = FIRST_LENS;

/**
 * The lens a floor is shown in: the one asked when it has a page for one,
 * else `FLOOR_FALLBACK`.
 */
export const floorLens = (asked: unknown): XrayLens =>
  isLiveLens(asked) && hasFloorPage(asked) ? asked : FLOOR_FALLBACK;

/**
 * An address's query through this lens. Rooms is X-ray without a lens in
 * the address, so a link to it has none.
 */
export const lensQuery = (
  query: LocationQuery,
  lens: XrayLens,
): LocationQuery => {
  if (lens !== FIRST_LENS) {
    return { ...query, lens };
  }

  return Object.fromEntries(
    Object.entries(query).filter(([key]) => key !== "lens"),
  );
};

/**
 * Where the name of a floor leads, on a page shown through this lens: that
 * floor, through the same lens, keeping what the way back keeps. Undefined
 * for a lens without a floor page: then the name is only a name.
 *
 * The lens the page shows, not the one in the address: a device asked for
 * through a lens without a device page shows Rooms, and its floor leads
 * where Rooms leads.
 */
export const floorTo = (
  floor: { id: string },
  lens: XrayLens,
  query: LocationQuery,
): RouteLocationRaw | undefined =>
  hasFloorPage(lens)
    ? {
        path: `/xray/floor/${encodeURIComponent(floor.id)}`,
        query: lensQuery(keptQuery(query), lens),
      }
    : undefined;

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
