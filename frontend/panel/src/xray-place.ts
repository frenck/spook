/**
 * One automation or script under the What uses it lens: everything it
 * touches, room by room, and the hubs those lean on. By what Spook can
 * read, and nothing to act on: the page only shows.
 *
 * What it does with each thing is its role there: it starts on it, checks
 * it, or changes it. Not what it changes it to: the answer has no such
 * thing, so nothing here says "off" or "to 10%".
 *
 * A device it reaches only through an area, floor or label is still one it
 * touches, by the steps that touch it there. Whether a script it calls
 * touches more is that script's own page: what a call touches is not
 * merged in here.
 *
 * A plain function of the answer and the overview, like `readHub`.
 */
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import type {
  XrayReach,
  XrayReachCall,
  XrayReachRole,
} from "@spook/shared/websocket/xray-reach";
import type { Icon } from "./spook-icons";
import { entityIconOf } from "./xray-area-icons";
import { drawnAs, readThings } from "./xray";
import { inListOrder } from "./xray-list";

/**
 * A thing, of no kind X-ray has an icon for: a helper, or one that is gone.
 * Not the icon of a device: it has none.
 */
const THING_ICON = "i-mdi-shape-outline";

/** The roles, in the order the page says them. */
export const PLACE_ROLES: readonly XrayReachRole[] = [
  "starts",
  "checks",
  "does",
];

/** One device it touches. */
export interface PlaceDevice {
  device: XrayDevice;
  roles: XrayReachRole[];
  /** Whether it reaches it only through an area, floor or label. */
  stepped: boolean;
  /** The hubs it connects through, nearest first. */
  hubs: string[];
}

/** One entity it names that has no device: a helper, or one that is gone. */
export interface PlaceLooseEntity {
  entityId: string;
  roles: XrayReachRole[];
  /** Whether it is there at all. */
  known: boolean;
  /**
   * The icon somebody gave it, else its domain's, else a shape. One that
   * is gone is a shape whatever it had.
   */
  icon: Icon;
}

/** What it touches in one room. */
export interface PlaceRoom {
  /** Null for no room yet. */
  id: string | null;
  devices: PlaceDevice[];
  /** How many physical devices the room has, touched or not. */
  of: number;
}

/** One hub what it touches leans on. */
export interface PlaceHub {
  /** The hub, undefined when the overview does not know it. */
  device: XrayDevice | undefined;
  id: string;
  /** How many of the devices it touches lean on it. */
  devices: number;
  /** Of those, how many it does each role with. */
  roles: Record<XrayReachRole, number>;
}

export interface PlaceReading {
  /** Every device it touches that is drawn in a room or in no room yet. */
  devices: PlaceDevice[];
  /** By area ID, null for no room yet. Only rooms with something touched. */
  rooms: Map<string | null, PlaceRoom>;
  /** How many rooms, no room yet left out: it is not a room. */
  roomCount: number;
  /** Devices it touches that the house does not draw, like a service. */
  outside: PlaceDevice[];
  /** Entities it names that have no device. */
  loose: PlaceLooseEntity[];
  /** What starts it, checks or is changed, by name, devices first. */
  named: Record<XrayReachRole, string[]>;
  /** How many things it changes: devices and entities without one. */
  changes: number;
  /** The rooms of what it changes, no room yet left out. */
  changesRooms: number;
  /** Most leaning first. */
  hubs: PlaceHub[];
  calls: XrayReachCall[];
  /** Why part of it is worked out only when it runs. */
  unsure: string[];
}

const emptyRoles = (): Record<XrayReachRole, number> => ({
  starts: 0,
  checks: 0,
  does: 0,
});

/** The physical devices of each room, by the device that stands for its twins. */
const roomsOf = (overview: XrayOverview) => {
  const things = readThings(overview);
  const devices = new Map(
    overview.devices.map((device) => [device.id, drawnAs(device, things)]),
  );
  const drawn = (id: string) => {
    const device = devices.get(id);
    return (
      device !== undefined &&
      device.kind !== "service" &&
      device.twin_of === null
    );
  };

  const areaOf = new Map<string, string | null>();
  const sizes = new Map<string | null, number>();
  for (const area of overview.areas) {
    const inIt = area.devices.filter(drawn);
    sizes.set(area.id, inIt.length);
    for (const id of inIt) {
      areaOf.set(id, area.id);
    }
  }
  const noRoom = overview.no_room.filter(drawn);
  sizes.set(null, noRoom.length);
  for (const id of noRoom) {
    areaOf.set(id, null);
  }
  return { devices, areaOf, sizes };
};

export const readPlace = (
  reach: XrayReach,
  overview: XrayOverview,
  entityName: (entityId: string) => string,
): PlaceReading => {
  const { devices, areaOf, sizes } = roomsOf(overview);

  const touched: PlaceDevice[] = [];
  const outside: PlaceDevice[] = [];
  for (const [id, reached] of Object.entries(reach.devices)) {
    const device = devices.get(id);
    if (!device) {
      continue;
    }
    const row: PlaceDevice = {
      device,
      roles: PLACE_ROLES.filter((role) => reached.roles.includes(role)),
      stepped: reached.how.every((how) => how !== "device" && how !== "entity"),
      hubs: reached.hubs,
    };
    (areaOf.has(id) ? touched : outside).push(row);
  }
  const byName = (first: PlaceDevice, second: PlaceDevice) =>
    first.device.name.localeCompare(second.device.name);
  touched.sort(byName);
  outside.sort(byName);

  const rooms = new Map<string | null, PlaceRoom>();
  for (const row of touched) {
    const area = areaOf.get(row.device.id) ?? null;
    const room = rooms.get(area) ?? {
      id: area,
      devices: [],
      of: sizes.get(area) ?? 0,
    };
    room.devices.push(row);
    rooms.set(area, room);
  }

  const loose: PlaceLooseEntity[] = reach.entities
    .filter((entity) => entity.device === null)
    .map((entity) => ({
      entityId: entity.entity_id,
      roles: PLACE_ROLES.filter((role) => entity.roles.includes(role)),
      known: entity.known,
      icon: entity.known
        ? entityIconOf(
            { domain: entity.entity_id.split(".", 1)[0]!, icon: entity.icon },
            THING_ICON,
          )
        : THING_ICON,
    }));

  const everyDevice = [...touched, ...outside];
  const named = Object.fromEntries(
    PLACE_ROLES.map((role) => [
      role,
      [
        ...everyDevice
          .filter((row) => row.roles.includes(role))
          .map((row) => row.device.name),
        ...loose
          .filter((entity) => entity.roles.includes(role))
          .map((entity) => entityName(entity.entityId)),
      ],
    ]),
  ) as Record<XrayReachRole, string[]>;

  const changedRooms = new Set(
    touched
      .filter((row) => row.roles.includes("does"))
      .map((row) => areaOf.get(row.device.id) ?? null)
      .filter((area) => area !== null),
  );

  // Per hub, what it does with the devices that lean on it: the counts of
  // the answer are the sum of the rows, so the two always agree.
  const roles = new Map<string, Record<XrayReachRole, number>>();
  for (const row of everyDevice) {
    for (const hub of row.hubs) {
      const counted = roles.get(hub) ?? emptyRoles();
      for (const role of row.roles) {
        counted[role] += 1;
      }
      roles.set(hub, counted);
    }
  }
  const hubs = Object.entries(reach.hubs).map(([id, count]): PlaceHub => ({
    id,
    device: devices.get(id),
    devices: count,
    roles: roles.get(id) ?? emptyRoles(),
  }));

  return {
    devices: touched,
    rooms,
    roomCount: [...rooms.keys()].filter((id) => id !== null).length,
    outside,
    loose,
    named,
    changes:
      everyDevice.filter((row) => row.roles.includes("does")).length +
      loose.filter((entity) => entity.roles.includes("does")).length,
    changesRooms: changedRooms.size,
    hubs,
    calls: reach.calls,
    unsure: reach.place.unsure,
  };
};

/** Whether a place address is one this page is for at all. */
export const isPlaceId = (id: string): boolean =>
  /^(automation|script)\.[^.]+$/.test(id);

/** The address of a place's page. */
export const placePath = (id: string): string =>
  `/xray/place/${encodeURIComponent(id)}`;

/**
 * Where Home Assistant shows the last runs of a place: an automation by
 * the `id` in its configuration, a script by its key. Undefined without
 * either: an automation from YAML without an `id` keeps no traces.
 */
export const tracePath = (
  kind: "automation" | "script",
  id: string | undefined,
): string | undefined =>
  id ? `/config/${kind}/trace/${encodeURIComponent(id)}` : undefined;

/** A room it comes to, with where it is, for the list. */
export interface PlaceRoomShown {
  room: PlaceRoom;
  /** Null for no room yet. */
  name: string | null;
  /** The floor, null when on none. */
  floor: string | null;
}

/**
 * The rooms it comes to in the order of a list: by floor, the way Home
 * Assistant orders them, then the rooms on no floor, then no room yet.
 */
export const roomsInOrder = (
  reading: PlaceReading,
  overview: XrayOverview,
): PlaceRoomShown[] => {
  const areas = new Map(overview.areas.map((area) => [area.id, area]));
  const floorIds = new Set(overview.floors.map((floor) => floor.id));
  const order: { id: string | null; floor: string | null }[] = [
    ...inListOrder(overview.floors).flatMap((floor) =>
      floor.areas.map((id) => ({ id, floor: floor.name })),
    ),
    ...overview.areas
      .filter((area) => area.floor === null || !floorIds.has(area.floor))
      .map((area) => ({ id: area.id, floor: null })),
    { id: null, floor: null },
  ];
  return order.flatMap(({ id, floor }) => {
    const room = reading.rooms.get(id);
    return room
      ? [
          {
            room,
            name: id === null ? null : (areas.get(id)?.name ?? id),
            floor,
          },
        ]
      : [];
  });
};
