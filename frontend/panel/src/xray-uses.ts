/**
 * The What uses it lens on the whole home: for every physical thing, how
 * many places use it, and for every room what uses something in it.
 *
 * A place is an automation, script, scene, group, helper, template or
 * dashboard. A thing without a count is found nowhere by what Spook can
 * read. That is not the same as unused: a template may name it when it
 * runs, or a dashboard Home Assistant draws by itself may show it. So it
 * is said plainly, never as a warning.
 *
 * A plain function of what it gets, like `readHome`: the same home and the
 * same counts read the same.
 */
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import type {
  XrayNotRead,
  XrayPlaceKinds,
  XrayUnsurePlace,
  XrayUsageCount,
  XrayUsageCounts,
} from "@spook/shared/websocket/xray-usage-counts";
import type { Icon } from "./spook-icons";
import type { DrawnArea, DrawnDevice, DrawnFloor, Home } from "./xray";
import { deviceIconOf } from "./xray-area-icons";

/**
 * How a square is drawn in this lens. Never by colour alone: used by
 * something is tinted, used by a lot is filled and carries its number, and
 * found nowhere is a quiet dashed outline. The big step is from used to
 * found nowhere: in a home of 200 devices, a mark only for a lot left
 * everything else looking the same.
 *
 * A hub found nowhere itself, while places name what is behind it, is
 * `behind`: found nowhere still, yet it never reads as unused. A hub that
 * places use itself keeps the mark of its own use: that already says it
 * is used.
 */
export type UseMark = "lots" | "used" | "behind" | "nowhere";

/**
 * From how many places on a thing is used by a lot. A light in a handful
 * of automations and a dashboard carries part of the house; one in a
 * single automation does not.
 */
export const LOTS = 4;

/** How many of the things used the most are named. */
export const MOST = 3;

/** A thing, and what uses it. */
export interface UsedThing {
  device: DrawnDevice;
  /** Its icon, the way the focus page picks it. */
  icon: Icon;
  /** Its room, null for one in no room yet. */
  area: DrawnArea | null;
  /** How many places use it: by name, or through its area, floor or label. */
  places: number;
  kinds: XrayPlaceKinds;
  /**
   * For a hub: how many places name a device behind it in its own network,
   * or one of its entities. Counted apart, never added to `places`; 0 for
   * anything else.
   */
  behind: number;
}

/** A room, or No room yet, in this lens. */
export interface UsesRoom {
  /** The places that use something in it, by kind. */
  kinds: XrayPlaceKinds;
  /** How many places use something in it. */
  places: number;
  /** How many of its things something uses. */
  used: number;
  /** How many of its things are found nowhere. */
  nowhere: number;
  /** Of those, the hubs found through what is behind them. */
  behind: number;
}

/** A floor, for the list. */
export interface UsesFloor {
  floor: DrawnFloor;
  devices: number;
  nowhere: number;
  /** Of those, the hubs found through what is behind them. */
  behind: number;
}

/** What was not read, split the way the page says it. */
export interface NotReadHome {
  /** Places that work out part of what they use only when they run. */
  unsure: XrayUnsurePlace[];
  /** Automations and scripts Home Assistant could not load. */
  notLoaded: XrayUnsurePlace[];
  /** Automations and scripts that are disabled: not loaded, not read. */
  disabled: number;
  /** Dashboards that would not load, by their address. */
  dashboardsNotLoaded: string[];
  /**
   * Dashboards without a configuration of their own, by their address:
   * Home Assistant decides what they show when they are opened.
   */
  dashboardsDrawn: string[];
}

export const readNotRead = (notRead: XrayNotRead): NotReadHome => ({
  unsure: notRead.unsure.filter(
    (place) => !place.unsure.includes("not_loaded"),
  ),
  notLoaded: notRead.unsure.filter((place) =>
    place.unsure.includes("not_loaded"),
  ),
  disabled: Object.values(notRead.disabled).reduce(
    (sum, count) => sum + count,
    0,
  ),
  dashboardsNotLoaded: notRead.dashboards_not_loaded,
  dashboardsDrawn: notRead.dashboards_drawn_by_home_assistant,
});

export interface UsesHome extends NotReadHome {
  /** The square of every physical thing, by the ID of its device. */
  marks: ReadonlyMap<string, UseMark>;
  /** Every physical thing, by the ID of its device. */
  things: ReadonlyMap<string, UsedThing>;
  /** By area ID, null for No room yet. */
  rooms: ReadonlyMap<string | null, UsesRoom>;
  floors: UsesFloor[];
  /** Every physical thing in the picture. */
  devices: number;
  /** How many of them something uses. */
  used: number;
  /** The things used the most, the most first. */
  most: UsedThing[];
  /** The things found nowhere, in the order of the picture. */
  nowhere: UsedThing[];
  /** Of those, the hubs found through what is behind them. */
  behind: number;
  /** Every place of the home, by kind. */
  kinds: XrayPlaceKinds;
  places: number;
}

/**
 * The count of one thing, area or floor, or none when nothing uses it.
 * Own keys only: an area or floor can have the ID `constructor`.
 */
export const countOf = (
  counts: Record<string, XrayUsageCount>,
  id: string,
): XrayUsageCount | undefined =>
  Object.prototype.hasOwnProperty.call(counts, id) ? counts[id] : undefined;

/** How many places a count says, by name and through together. */
const placesOf = (count: { direct: number; through: number } | undefined) =>
  count ? count.direct + count.through : 0;

/**
 * The mark of a thing used by this many places, with this many naming what
 * is behind it when it is a hub.
 */
export const useMarkOf = (places: number, behind = 0): UseMark => {
  if (places === 0) {
    return behind > 0 ? "behind" : "nowhere";
  }
  return places >= LOTS ? "lots" : "used";
};

/** Every thing in the picture, with its room, in the order of the picture. */
const thingsOf = (
  home: Home,
): { device: DrawnDevice; area: DrawnArea | null }[] => [
  ...home.floors.flatMap((floor) =>
    floor.areas.flatMap((area) =>
      area.devices.map((device) => ({ device, area })),
    ),
  ),
  ...home.loose.flatMap((area) =>
    area.devices.map((device) => ({ device, area })),
  ),
  ...home.noRoom.map((device) => ({ device, area: null })),
];

export const readUses = (
  home: Home,
  overview: XrayOverview,
  counts: XrayUsageCounts,
): UsesHome => {
  const devices = new Map(
    overview.devices.map((device) => [device.id, device]),
  );

  const twinsOf = new Map<string, XrayDevice[]>();
  for (const device of overview.devices) {
    if (device.twin_of !== null) {
      twinsOf.set(device.twin_of, [
        ...(twinsOf.get(device.twin_of) ?? []),
        device,
      ]);
    }
  }

  // A hub when any of its twins is one, the way the picture reads it.
  const iconOf = (id: string): Icon => {
    const own = devices.get(id);
    const parts = own ? [own, ...(twinsOf.get(id) ?? [])] : [];
    // The domain and its device class from the same part: a motion sensor
    // stays one.
    const typed = parts.find((part) => part.domain !== null);
    return deviceIconOf({
      kind: parts.some((part) => part.kind === "hub") ? "hub" : "device",
      domain: typed?.domain ?? null,
      device_class: typed?.device_class ?? null,
      icon: typed?.icon ?? null,
    });
  };

  const things: UsedThing[] = thingsOf(home).map(({ device, area }) => {
    const count = countOf(counts.things, device.id);
    return {
      device,
      icon: iconOf(device.id),
      area,
      places: placesOf(count),
      kinds: count?.kinds ?? {},
      // Own keys only, like `countOf`.
      behind: Object.prototype.hasOwnProperty.call(counts.behind, device.id)
        ? counts.behind[device.id]!.places
        : 0,
    };
  });

  const marks = new Map(
    things.map((thing) => [
      thing.device.id,
      useMarkOf(thing.places, thing.behind),
    ]),
  );
  // A hub found through what is behind it is found nowhere still: the
  // counts stay what the tool says.
  const nowhereIn = (devices: readonly DrawnDevice[]) =>
    devices.filter((device) => {
      const mark = marks.get(device.id);
      return mark === "nowhere" || mark === "behind";
    }).length;
  const behindIn = (devices: readonly DrawnDevice[]) =>
    devices.filter((device) => marks.get(device.id) === "behind").length;
  const usedIn = (devices: readonly DrawnDevice[]) =>
    devices.length - nowhereIn(devices);

  const rooms = new Map<string | null, UsesRoom>();
  for (const area of [
    ...home.floors.flatMap((floor) => floor.areas),
    ...home.loose,
  ]) {
    const count = countOf(counts.areas, area.id);
    rooms.set(area.id, {
      kinds: count?.kinds ?? {},
      places: placesOf(count),
      used: usedIn(area.devices),
      nowhere: nowhereIn(area.devices),
      behind: behindIn(area.devices),
    });
  }
  // No room yet has no count of its own: nothing can name it. Its things
  // can still be used, each by name.
  rooms.set(null, {
    kinds: {},
    places: 0,
    used: usedIn(home.noRoom),
    nowhere: nowhereIn(home.noRoom),
    behind: behindIn(home.noRoom),
  });

  const floors = home.floors.map((floor) => ({
    floor,
    devices: floor.devices,
    nowhere: floor.areas.reduce(
      (sum, area) => sum + nowhereIn(area.devices),
      0,
    ),
    behind: floor.areas.reduce((sum, area) => sum + behindIn(area.devices), 0),
  }));

  // The most first; the same count by name, so the list never jumps.
  const most = things
    .filter((thing) => thing.places > 0)
    .sort(
      (first, second) =>
        second.places - first.places ||
        first.device.name.localeCompare(second.device.name),
    )
    .slice(0, MOST);

  return {
    marks,
    things: new Map(things.map((thing) => [thing.device.id, thing])),
    rooms,
    floors,
    devices: things.length,
    used: things.filter((thing) => thing.places > 0).length,
    most,
    nowhere: things.filter((thing) => thing.places === 0),
    behind: things.filter((thing) => marks.get(thing.device.id) === "behind")
      .length,
    kinds: counts.kinds,
    places: counts.places,
    ...readNotRead(counts.not_read),
  };
};
