/**
 * X-ray's picture of the whole home: what is drawn, and where.
 *
 * Two steps, both plain functions of what they get, so the same home gives
 * the same picture every time and the kitchen is where it was yesterday:
 *
 * - `readHome` turns the overview of the backend into what the picture
 *   shows: floors top down, their areas, a square per physical thing.
 * - `layoutHome` puts all of it somewhere: the house for two floors or more,
 *   one roof for one floor or none. What is marked outside stands apart,
 *   for a page that asks for it: see `xray-outside-layout.ts`.
 *
 * Positions are in the picture's own pixels. The page scales the whole
 * picture to fit, and zooms and pans it on request. Nothing here measures
 * text in the browser: widths come from the length of a name, so a layout
 * never depends on a font that loaded late.
 */
import type {
  XrayArea,
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { textLines } from "./text-lines";
import {
  apartOf,
  besideOrUnder,
  captionHeight,
  outsideBeside,
  outsideUnder,
  saysNothingInside,
  type FloorPart,
} from "./xray-outside-layout";

/** How a square is drawn. Never by colour alone: each has its own shape. */
export type Mark = "device" | "hub" | "unreachable" | "low" | "off";

/** A physical thing, drawn as one square. */
export interface DrawnDevice {
  id: string;
  name: string;
  mark: Mark;
  /** How full its emptiest battery is, when it says. */
  battery: number | null;
}

export interface DrawnArea {
  id: string;
  name: string;
  icon: string | null;
  /** The things in it, by name. Services and the other half of a twin are not. */
  devices: DrawnDevice[];
  unreachable: DrawnDevice[];
  /** The things with a low battery, emptiest first. */
  low: DrawnDevice[];
  /** Marked outside, itself or by its floor: Spook's mark, not Home Assistant's. */
  outside: boolean;
}

/** What a room holds besides its squares, for the counts of a floor. */
export interface AreaCounts {
  /** Its things that are hubs, a thing by its twins too. */
  hubs: number;
  /** Its services: never drawn, counted apart. */
  services: number;
}

export interface DrawnFloor {
  id: string;
  name: string;
  areas: DrawnArea[];
  /** The things on this floor, all its areas together. */
  devices: number;
  /** Marked outside: every area on it is outside too. */
  outside: boolean;
  /** Its place in Home Assistant's own order, for a list: `inListOrder`. */
  position: number;
}

/** A thing that needs a look, and the area it is in, if any. */
export interface Noted {
  device: DrawnDevice;
  area: DrawnArea | null;
}

export interface Home {
  /** Top down: the first is the top of the house. */
  floors: DrawnFloor[];
  /** The areas on no floor, in the order of the user. */
  loose: DrawnArea[];
  /** The things in no room yet. */
  noRoom: DrawnDevice[];
  counts: {
    /** Null on a floor: its own page counting one floor says nothing. */
    floors: number | null;
    areas: number;
    /** Physical things: twins count once. */
    devices: number;
    /** Null on a floor: the overview has no entities per room. */
    entities: number | null;
    hubs: number;
    /** Services, like a weather forecast. Left out of the picture. */
    services: number;
  };
  unreachable: Noted[];
  /** Emptiest first. */
  low: Noted[];
  /** How many things are switched off. */
  off: number;
  /** By area ID: what each room holds besides its squares. */
  areaCounts: ReadonlyMap<string, AreaCounts>;
}

/**
 * The square of a device. Switched off and not reachable say what it is
 * doing, which matters more than being a hub. A low battery only shows when
 * the backend says so: the level that counts as low is Spook's setting, not
 * the page's to guess.
 */
export const markOf = (device: XrayDevice): Mark => {
  if (device.state === "disabled") {
    return "off";
  }
  if (device.state === "unavailable") {
    return "unreachable";
  }
  if (device.battery_low) {
    return "low";
  }
  return device.kind === "hub" ? "hub" : "device";
};

/**
 * Whether a device gets a square of its own. A service lives nowhere, and
 * the second half of a twin is the same physical thing as its leader: the
 * leader's square is theirs.
 */
const isDrawn = (device: XrayDevice): boolean =>
  device.kind !== "service" && device.twin_of === null;

const drawDevice = (device: XrayDevice): DrawnDevice => ({
  id: device.id,
  name: device.name,
  mark: markOf(device),
  battery: device.battery,
});

/**
 * Twins are one physical thing, whichever integration reports it. The
 * leader says where it is, the group says what it is:
 *
 * - A hub when any of them is one. The backend picks a leader by area, not
 *   by kind.
 * - Switched off only when all of them are. A leader can be disabled while
 *   its twin still works: then the square says what the twin is doing.
 * - The battery is the emptiest of them, and low when any of them is.
 * - What it is comes from one of them: the leader when it says, else the
 *   first twin by ID that does, whichever of them it is asked for. Its
 *   device class and icon come along from that same one, so a motion
 *   sensor's icon never lands on a router.
 */
export const withTwins = (
  device: XrayDevice,
  twins: readonly XrayDevice[],
): XrayDevice => {
  if (twins.length === 0) {
    return device;
  }

  const group = [device, ...twins];
  const levels = group.flatMap((each) =>
    each.battery === null ? [] : [each.battery],
  );
  const working = group.filter((each) => each.state !== "disabled");
  let state = device.state;
  if (state === "disabled" && working.length > 0) {
    state = working.some((each) => each.state === "ok") ? "ok" : "unavailable";
  }

  // The leader first, whichever of them this is about: the page of a twin
  // says what the thing is the way its room does.
  const leader = group.find((each) => each.twin_of === null);
  const typed = [
    ...(leader ? [leader] : []),
    ...group
      .filter((each) => each !== leader)
      .sort((first, second) => first.id.localeCompare(second.id)),
  ].find((each) => each.domain !== null);

  return {
    ...device,
    kind: group.some((each) => each.kind === "hub") ? "hub" : device.kind,
    state,
    battery: levels.length > 0 ? Math.min(...levels) : null,
    battery_low: group.some((each) => each.battery_low),
    domain: typed?.domain ?? null,
    device_class: typed?.device_class ?? null,
    icon: typed?.icon ?? null,
  };
};

const byBattery = (first: DrawnDevice, second: DrawnDevice) =>
  (first.battery ?? 100) - (second.battery ?? 100);

/**
 * Every device of the overview as the thing it is part of, by its ID: a
 * twin's ID gives the same thing as its leader's. Worked out once, so every
 * place that draws a device reads a twin the same way.
 */
export const readThings = (overview: XrayOverview): Map<string, XrayDevice> => {
  const twinsOf = new Map<string, XrayDevice[]>();
  for (const device of overview.devices) {
    if (device.twin_of !== null) {
      twinsOf.set(device.twin_of, [
        ...(twinsOf.get(device.twin_of) ?? []),
        device,
      ]);
    }
  }

  const byId = new Map(overview.devices.map((device) => [device.id, device]));
  const things = new Map<string, XrayDevice>();
  for (const device of overview.devices) {
    const leader = byId.get(device.twin_of ?? device.id) ?? device;
    const thing =
      things.get(leader.id) ?? withTwins(leader, twinsOf.get(leader.id) ?? []);
    things.set(leader.id, thing);
    things.set(device.id, thing);
  }
  return things;
};

/**
 * A device of the overview with what it is and its icon from the thing it
 * is part of, so its twin draws it the same way. The rest stays its own:
 * its name and its place, and whether it is a hub, since a plain twin of
 * a hub is no hub where it connects.
 */
export const drawnAs = <Row extends XrayDevice>(
  device: Row,
  things: ReadonlyMap<string, XrayDevice>,
): Row => {
  const thing = things.get(device.id);
  if (!thing) {
    return device;
  }

  return {
    ...device,
    domain: thing.domain,
    device_class: thing.device_class,
    icon: thing.icon,
  };
};

/** What the picture shows of the home in this overview. */
export const readHome = (overview: XrayOverview): Home => {
  // A square per physical thing, its twins taken in. The counts below come
  // from the same things, so the picture and the numbers agree.
  const all = readThings(overview);
  const things = new Map(
    overview.devices
      .filter(isDrawn)
      .map((device) => [device.id, all.get(device.id)!]),
  );

  const drawnOf = (ids: readonly string[]): DrawnDevice[] =>
    ids.flatMap((id) => {
      const thing = things.get(id);
      return thing ? [drawDevice(thing)] : [];
    });

  const byId = new Map(overview.devices.map((device) => [device.id, device]));

  const drawArea = (area: XrayArea): DrawnArea => {
    const drawn = drawnOf(area.devices);
    return {
      id: area.id,
      name: area.name,
      icon: area.icon,
      devices: drawn,
      unreachable: drawn.filter((device) => device.mark === "unreachable"),
      low: drawn.filter((device) => device.mark === "low").sort(byBattery),
      outside: area.outside,
    };
  };

  // By the thing, its twins taken in, the way the whole home counts them.
  const areaCounts = new Map(
    overview.areas.map((area): [string, AreaCounts] => [
      area.id,
      {
        hubs: area.devices.filter((id) => things.get(id)?.kind === "hub")
          .length,
        services: area.devices.filter((id) => {
          const each = byId.get(id);
          return each?.kind === "service" && each.twin_of === null;
        }).length,
      },
    ]),
  );

  const areas = new Map(
    overview.areas.map((area) => [area.id, drawArea(area)]),
  );
  const floorIds = new Set(overview.floors.map((floor) => floor.id));

  const floors = overview.floors.map((floor): DrawnFloor => {
    const onFloor = floor.areas.flatMap((id) => {
      const area = areas.get(id);
      return area ? [area] : [];
    });
    return {
      id: floor.id,
      name: floor.name,
      areas: onFloor,
      devices: onFloor.reduce((sum, area) => sum + area.devices.length, 0),
      outside: floor.outside,
      position: floor.position,
    };
  });

  const loose = overview.areas
    .filter((area) => area.floor === null || !floorIds.has(area.floor))
    .map((area) => areas.get(area.id)!);

  const noRoom = drawnOf(overview.no_room);
  const inAreas = [...areas.values()];
  const noted = (mark: Mark): Noted[] => [
    ...inAreas.flatMap((area) =>
      area.devices
        .filter((device) => device.mark === mark)
        .map((device) => ({ device, area })),
    ),
    ...noRoom
      .filter((device) => device.mark === mark)
      .map((device) => ({ device, area: null })),
  ];

  // Only what has a place: a room, or No room yet. A device switched off
  // without a room has neither, and the backend leaves it off the list.
  const placed = new Set([
    ...overview.areas.flatMap((area) => area.devices),
    ...overview.no_room,
  ]);
  const drawnDevices = [...things.values()].filter((device) =>
    placed.has(device.id),
  );

  return {
    floors,
    loose,
    noRoom,
    counts: {
      floors: overview.counts.floors,
      areas: overview.counts.areas,
      // What is drawn: a twin once, and a service not at all. The backend's
      // `things` counts services along, which the page counts apart.
      devices: drawnDevices.length,
      entities: overview.counts.entities,
      hubs: drawnDevices.filter((device) => device.kind === "hub").length,
      services: overview.devices.filter(
        (device) => device.kind === "service" && !device.twin_of,
      ).length,
    },
    unreachable: noted("unreachable"),
    low: noted("low").sort((first, second) =>
      byBattery(first.device, second.device),
    ),
    off: drawnDevices.filter((device) => device.state === "disabled").length,
    areaCounts,
  };
};

/**
 * The home cut down to one floor: its rooms only, nothing on no floor and
 * nothing in no room. For a page of one floor, which draws it the way the
 * whole home is drawn. Undefined for a floor the home does not have.
 *
 * It counts what is on the floor. A twin counts on the floor of its
 * leader, where its square is drawn. Entities are not counted: the
 * overview does not say them per room. Nor are floors: one, always.
 */
export const homeOfFloor = (home: Home, floorId: string): Home | undefined => {
  const floor = home.floors.find((each) => each.id === floorId);
  if (!floor) {
    return undefined;
  }

  const onFloor = (noted: Noted) =>
    noted.area !== null && floor.areas.includes(noted.area);
  const sum = (count: (area: DrawnArea) => number) =>
    floor.areas.reduce((total, area) => total + count(area), 0);
  return {
    ...home,
    floors: [floor],
    loose: [],
    noRoom: [],
    counts: {
      floors: null,
      areas: floor.areas.length,
      devices: floor.devices,
      entities: null,
      hubs: sum((area) => home.areaCounts.get(area.id)?.hubs ?? 0),
      services: sum((area) => home.areaCounts.get(area.id)?.services ?? 0),
    },
    unreachable: home.unreachable.filter(onFloor),
    low: home.low.filter(onFloor),
    off: sum(
      (area) => area.devices.filter((device) => device.mark === "off").length,
    ),
  };
};

/**
 * The home cut down to one room: on its floor, or on none, and nothing
 * else. For a page of one room that counts what the whole home counts, the
 * same way. Undefined for a room the home does not have.
 */
export const homeOfArea = (home: Home, areaId: string): Home | undefined => {
  const floor = home.floors.find((each) =>
    each.areas.some((area) => area.id === areaId),
  );
  const area = (floor?.areas ?? home.loose).find((each) => each.id === areaId);
  if (!area) {
    return undefined;
  }

  const inArea = (noted: Noted) => noted.area?.id === areaId;
  return {
    ...home,
    floors: floor
      ? [{ ...floor, areas: [area], devices: area.devices.length }]
      : [],
    loose: floor ? [] : [area],
    noRoom: [],
    counts: {
      ...home.counts,
      floors: floor ? 1 : 0,
      areas: 1,
      devices: area.devices.length,
    },
    unreachable: home.unreachable.filter(inArea),
    low: home.low.filter(inArea),
  };
};

// ---------------------------------------------------------------------------
// Where everything goes.
// ---------------------------------------------------------------------------

/** A square and the gap after it. */
export const PITCH = 14;
/** The gap after a square. */
const SQUARE_GAP = 5;
/** Between two tiles. */
export const GAP = 12;
/**
 * Air under the drawing of a house or a roof, below its ground line: part of
 * the picture, nothing to see. A picture fits when what is drawn does.
 */
export const AIR_UNDER = 40;
/** Where the house starts: the floor names go left of it. */
export const HOUSE_X = 118;
/** How wide the house is, walls included. */
export const HOUSE_WIDTH = 920;
/**
 * How tall the words over the areas on no floor are, beside the house: the
 * title, and a sentence that wraps to five lines in the narrow column.
 * Room for all of it, so it never runs into the first area under it.
 */
const LOOSE_HEAD = 18 + 4 + 5 * 16;

/** How wide the column beside the house is: No room yet, areas on no floor. */
export const COLUMN_WIDTH = 150;

/** The width of one character of a name, roughly, at the size tiles use. */
const NAME_CHARACTER = 7.4;
/** The same for the sentence under the squares, at its smaller size. */
const SAY_CHARACTER = 6.3;
/**
 * The first guess for what a tile says takes two lines at most. The page
 * measures it once drawn: it wraps, never cut off, however many lines.
 */
const SAY_LINES = 2;

/**
 * What a tile says under its squares, when something in it needs a look.
 * Given by the page, in the language of the moment.
 */
export type SayOf = (area: DrawnArea) => string | undefined;

/** An area, placed. */
export interface PlacedTile {
  area: DrawnArea;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Not in the house: on no floor, or marked outside. Drawn dashed. */
  outside: boolean;
  say: string | undefined;
}

/** The name of a floor, left of its storey. */
export interface Rail {
  floor: DrawnFloor;
  /** Where its middle is, or with `above`, where its top is. */
  y: number;
  /** Over its rooms instead of left of them, on a narrow screen. */
  above?: { x: number; width: number };
}

/** A part of the house, drawn as a line. */
export interface Line {
  d: string;
  kind: "roof" | "wall" | "ground" | "storey" | "card" | "shelf";
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Shape = "house" | "roof";

export interface Layout {
  shape: Shape;
  /** The size of the whole picture. */
  width: number;
  height: number;
  tiles: PlacedTile[];
  rails: Rail[];
  lines: Line[];
  /** Spook, on the ridge. */
  ghost: { x: number; y: number; size: number };
  /** No room yet, when there are things without one. */
  corner: Box | undefined;
  /** The words over the areas on no floor, when there are any. */
  looseHead: (Box & { beside: boolean }) | undefined;
  /** The words under a roof without floors. */
  noFloors: Box | undefined;
  /** A floor with no areas on it yet: its storey, empty. */
  emptyFloors: (Box & { floor: DrawnFloor })[];
  /**
   * A storey whose areas are all outside: it says so. Without a floor, the
   * one storey of a house that has everything outside.
   */
  nothingInside?: (Box & { floor: DrawnFloor | undefined })[];
  /** What is marked outside, apart from the house, for a lens that does. */
  outside?: OutsideGroup;
}

/**
 * What is marked outside: beside the house in a column, or under it in
 * rows. Its floors top first, each with its name over its areas, then the
 * areas on no floor, without a name.
 */
export interface OutsideGroup {
  /** The title and its sentence. */
  head: Box;
  /** In a column beside the house, or else in rows under it. */
  beside: boolean;
  parts: OutsidePart[];
}

export interface OutsidePart {
  floor: DrawnFloor | undefined;
  /** The name of the floor, over its areas. */
  caption: Box | undefined;
  /** Its areas: their tiles are among the layout's, drawn once. */
  areas: string[];
  /** An outside floor with no areas yet. */
  empty: Box | undefined;
}

/** The narrowest an area's tile can be: its icon, name and count. */
export const minWidth = (area: DrawnArea): number =>
  84 +
  NAME_CHARACTER * area.name.length +
  8 * String(area.devices.length).length;

/** How wide a tile would like to be on its own, like in the gable. */
const comfortableWidth = (area: DrawnArea): number =>
  Math.max(minWidth(area), 150 + area.devices.length * 4);

/** What a tile takes off its width for squares: padding and the border. */
const TILE_INSET = 2 * 12 + 2 * 1;
/** The same for No room yet, with its thicker dashed border. */
export const CORNER_INSET = 2 * 12 + 2 * 1.5;

/** One line of the name of a tile: its `leading-5`. */
export const NAME_LINE = 20;
/** The icon before the name, and the `gap-1.75` between what sits in a row. */
const NAME_ICON = 18;
const NAME_GAP = 7;

/**
 * How tall the name of a tile is drawn at this width. A long one wraps
 * over more lines, never cut with an ellipsis: at a phone's width there is
 * no wider tile to give it. Beside it are the icon, and what the lens puts
 * right of the name, `right` pixels wide.
 */
export const nameHeight = (
  area: DrawnArea,
  width: number,
  right: number,
): number => {
  // A gap after the icon, and one more before what sits right of the name.
  const gaps = right > 0 ? 2 * NAME_GAP : NAME_GAP;
  return (
    NAME_LINE *
    textLines(area.name, 13.5, width - TILE_INSET - NAME_ICON - gaps - right)
  );
};

/** The device count right of a name: its `ps-1` and its digits. */
export const countWidth = (count: number): number =>
  4 + 8 * String(count).length;

/**
 * How many squares fit next to each other in a box this wide. The last
 * square needs no gap after it.
 */
export const columnsIn = (width: number, inset = TILE_INSET): number =>
  Math.max(1, Math.floor((width - inset + SQUARE_GAP) / PITCH));

/**
 * How tall a tile is: its name, its squares, and what it says. `said` is
 * how tall the page measured what it says, once drawn.
 */
export const tileHeight = (
  area: DrawnArea,
  width: number,
  say: string | undefined,
  said?: number,
): number => {
  const rows = Math.max(
    1,
    Math.ceil(Math.max(area.devices.length, 1) / columnsIn(width)),
  );
  // Padding, the name, the squares, padding, and the border.
  let height =
    11 +
    nameHeight(area, width, countWidth(area.devices.length)) +
    10 +
    rows * PITCH -
    5 +
    10 +
    2;
  if (say) {
    // Until it is drawn, a guess from its length. Characters are not equally
    // wide in every language, so the measured height wins.
    const guess =
      15 *
      Math.min(
        SAY_LINES,
        Math.ceil((say.length * SAY_CHARACTER) / (width - TILE_INSET)),
      );
    height += 6 + (said ?? guess);
  }
  return height;
};

/** A run of areas next to each other: each with where it starts, and its width. */
type PackedLine = { area: DrawnArea; x: number; width: number }[];

/** Areas cut in this many lines, as evenly as they go, in their order. */
const cut = (areas: DrawnArea[], lines: number): DrawnArea[][] => {
  const result: DrawnArea[][] = [];
  let start = 0;
  for (let line = 0; line < lines; line++) {
    const size = Math.ceil((areas.length - start) / (lines - line));
    result.push(areas.slice(start, start + size));
    start += size;
  }
  return result.filter((line) => line.length > 0);
};

const fits = (line: DrawnArea[], width: number) =>
  line.reduce((sum, area) => sum + minWidth(area), 0) +
    GAP * (line.length - 1) <=
  width;

/**
 * Areas side by side, every line exactly as wide as the room given. As few
 * lines as fit, the areas spread evenly over them. In a line, a tile gets
 * room by how many things are in it, never less than its name needs.
 */
export const pack = (areas: DrawnArea[], width: number): PackedLine[] => {
  let lines = [areas];
  for (let count = 1; count <= areas.length; count++) {
    lines = cut(areas, count);
    if (lines.every((line) => fits(line, width))) {
      break;
    }
  }

  return lines.map((line) => {
    const room = width - GAP * (line.length - 1);
    const weight = (area: DrawnArea) =>
      Math.max(area.devices.length, 3) ** 0.75 + 2;

    // Spread the room by weight. A tile that gets less than its name needs
    // gets what it needs, and the rest is spread again over the others.
    const fixed = new Map<string, number>();
    let widths = new Map<string, number>();
    for (let round = 0; round < line.length; round++) {
      const free = line.filter((area) => !fixed.has(area.id));
      const left = room - [...fixed.values()].reduce((sum, w) => sum + w, 0);
      const total = free.reduce((sum, area) => sum + weight(area), 0);
      widths = new Map(
        free.map((area) => [area.id, (left * weight(area)) / total]),
      );
      const small = free.filter(
        (area) => (widths.get(area.id) ?? 0) < minWidth(area),
      );
      if (small.length === 0) {
        break;
      }
      for (const area of small) {
        fixed.set(area.id, Math.min(minWidth(area), room));
      }
    }
    for (const [id, fixedWidth] of fixed) {
      widths.set(id, fixedWidth);
    }

    let x = 0;
    return line.map((area) => {
      const placed = { area, x, width: widths.get(area.id) ?? room };
      x += placed.width + GAP;
      return placed;
    });
  });
};

/**
 * How tall what a lens draws in a tile and in No room yet makes them. The
 * squares of Rooms by default. A lens with more in a tile, like Connections
 * with an icon per device, gets taller tiles: the same areas, in the same
 * order, on the same storeys.
 */
export interface Sizes {
  tile: (area: DrawnArea, width: number, say: string | undefined) => number;
  corner: (count: number) => number;
  /**
   * From one row of rooms to the next, and to a floor under it, when a
   * lens draws more in the gap than `GAP` holds, like Connections' lines.
   */
  rowGap?: number;
  /**
   * What a lens draws along the walls, beside the rooms: kept free of a
   * floor's name beside the house, and of the edge of the picture.
   */
  gutter?: number;
  /**
   * Between the house and the column of Outside beside it, at least, when
   * a lens draws more in that gap than it holds, like Connections' lines up
   * the house's wall and up to the column.
   */
  besideGap?: number;
}

/** Areas packed into a box this wide, from here. Returns their height. */
const storey = (
  tiles: PlacedTile[],
  areas: DrawnArea[],
  x: number,
  y: number,
  width: number,
  options: { minHeight: number; outside?: boolean; sayOf: SayOf; sizes: Sizes },
): number => {
  const top = y;
  for (const line of pack(areas, width)) {
    const height = Math.max(
      options.minHeight,
      ...line.map((placed) =>
        options.sizes.tile(
          placed.area,
          placed.width,
          options.sayOf(placed.area),
        ),
      ),
    );
    for (const placed of line) {
      tiles.push({
        area: placed.area,
        x: x + placed.x,
        y,
        width: placed.width,
        height,
        outside: options.outside ?? false,
        say: options.sayOf(placed.area),
      });
    }
    y += height + GAP;
  }
  return y - GAP - top;
};

/** How tall the No room yet corner is, for this many things. */
export const cornerHeight = (count: number): number =>
  11 +
  20 +
  10 +
  Math.ceil(count / columnsIn(COLUMN_WIDTH, CORNER_INSET)) * PITCH -
  5 +
  30;

/** Areas in a row, as wide as they like to be, at most the house. */
const rowWidth = (areas: DrawnArea[]): number =>
  Math.min(
    HOUSE_WIDTH - 32,
    areas.reduce((sum, area) => sum + comfortableWidth(area), 0) +
      GAP * (areas.length - 1),
  );

/** What a page draws apart from the house. */
export interface HomeOptions {
  /**
   * What is marked outside stands beside the house, or under it when it
   * does not fit there. Under a roof, always under it. Off, an area marked
   * outside stays in its storey.
   */
  outsideBeside?: boolean;
  /**
   * What is outside always under the house, never beside it: the picture a
   * column beside the house is measured against.
   */
  outsideUnder?: boolean;
  /**
   * How much of the picture shows across at rest, in its own units, from
   * its left edge: Outside stands beside the house only when its column
   * ends within it, never cut off at rest. Without it, any width.
   */
  restWidth?: number;
}

/** Between the house and what is outside under it. */
const UNDER_GAP = 24;

/**
 * How wide Outside under the house is, from `x`: as wide as the house
 * inside, `inner`, but never past what shows at rest. Its words wrap and
 * its areas pack to that, never cut off at rest. A column wide at least
 * when that fits; on the narrowest phone it does not, and the room left
 * wins: wrapped words read, cut ones do not.
 */
const underWidth = (inner: number, x: number, options: HomeOptions): number =>
  Math.min(inner, (options.restWidth ?? Infinity) - x);

/** The house: a roof, storeys, the ground. For two floors or more. */
const layoutHouse = (
  home: Home,
  sayOf: SayOf,
  sizes: Sizes,
  options: HomeOptions,
): Layout => {
  const apart = options.outsideBeside === true;
  const split = apartOf(home, apart);

  /**
   * The house with what is outside beside it, `columns` areas wide, or
   * under it. Undefined when the column does not fit beside the wall.
   */
  const draw = (beside: boolean, columns = 1): Layout | undefined => {
    const x0 = HOUSE_X;
    const width = HOUSE_WIDTH;
    const inner = width - 32;
    const tiles: PlacedTile[] = [];
    const rails: Rail[] = [];
    const lines: Line[] = [];
    const emptyFloors: Layout["emptyFloors"] = [];
    const nothingInside: NonNullable<Layout["nothingInside"]> = [];

    // A top floor that is small enough lives in the gable, like an attic.
    const [top, ...rest] = split.storeys;
    const gableWidth = top ? rowWidth(top.areas) : 0;
    const gable =
      top?.floor && top.areas.length > 0 && gableWidth <= width * 0.5
        ? { floor: top.floor, areas: top.areas }
        : undefined;
    const floors = gable ? rest : split.storeys;

    // With nothing in the gable, a lower roof: Spook on it fills it.
    const apex = gable ? 92 : 108;
    let eaves = gable ? 262 : 196;

    if (gable) {
      // As high up as the roof is wide enough for the row, never above the
      // ghost. A tall row pushes the eaves down, which makes the roof
      // steeper and narrower at the row's top: the row moves down with it.
      // The gable only takes a row up to half the house wide, so the roof
      // always reaches well past it, and the row stays near the top.
      const halfRoof = width / 2 + 26;
      const halfRow = gableWidth / 2 + 16;
      const rowHeight = storey([], gable.areas, 0, 0, gableWidth, {
        minHeight: 78,
        sayOf,
        sizes,
      });
      const belowApex = Math.max(
        (halfRow / halfRoof) * (eaves + 8 - apex),
        (halfRow * (rowHeight + 14 + 8)) / (halfRoof - halfRow),
      );
      const gableTop = Math.max(150, apex + belowApex);
      const height = storey(
        tiles,
        gable.areas,
        x0 + (width - gableWidth) / 2,
        gableTop,
        gableWidth,
        { minHeight: 78, sayOf, sizes },
      );
      rails.push({ floor: gable.floor, y: gableTop + height / 2 });
      eaves = Math.max(eaves, gableTop + height + 14);
    }

    let y = eaves + 14;
    floors.forEach(({ floor, areas }, index) => {
      let height = 128;
      if (areas.length > 0) {
        height = storey(tiles, areas, x0 + 16, y, inner, {
          minHeight: 128,
          sayOf,
          sizes,
        });
      } else if (apart && saysNothingInside(split, floor)) {
        nothingInside.push({ x: x0 + 16, y, width: inner, height, floor });
      } else if (floor) {
        emptyFloors.push({ x: x0 + 16, y, width: inner, height, floor });
      }
      if (floor) {
        rails.push({ floor, y: y + height / 2 });
      }
      y += height + 14;
      if (index < floors.length - 1) {
        lines.push({ d: `M${x0} ${y - 7}H${x0 + width}`, kind: "storey" });
      }
    });
    const ground = y;

    const columnX = x0 + width + 48;
    const corner =
      home.noRoom.length > 0
        ? {
            x: columnX,
            y: 104,
            width: COLUMN_WIDTH,
            height: sizes.corner(home.noRoom.length),
          }
        : undefined;
    const roomAbove = corner ? corner.y + corner.height + 24 : 24;

    let outside: OutsideGroup | undefined;
    let bottom = ground;
    let groundTo = x0 + width + 60;
    if (beside) {
      // On the ground beside the house, under No room yet, no higher than
      // the wall. As wide as the names in it read: the house keeps its
      // width, the picture gets wider.
      const areaWidth = Math.max(
        COLUMN_WIDTH,
        ...split.outside.flatMap((part) => part.areas).map(minWidth),
      );
      outside = outsideBeside(tiles, split.outside, {
        x: columnX,
        areaWidth,
        columns,
        gap: GAP,
        bottom: ground - 14,
        ceiling: Math.max(eaves, roomAbove),
        rowGap: GAP,
        sizes,
        sayOf,
        captionHeight,
      });
      if (!outside) {
        return undefined;
      }

      // Past what shows at rest, the column is cut off: under the house.
      const restWidth = options.restWidth ?? Infinity;
      if (columnX + outside.head.width > restWidth) {
        return undefined;
      }

      groundTo = columnX + outside.head.width + 20;
    } else if (split.outside.length > 0) {
      // Under the house, in rows, before the areas on no floor.
      const outsideWidth = underWidth(inner, x0 + 16, options);
      const under = outsideUnder(split.outside, {
        x: x0 + 16,
        top: ground + UNDER_GAP,
        width: outsideWidth,
        captionHeight,
        placeRows: (part, _, at) =>
          storey(
            tiles,
            part.areas,
            x0 + 16,
            at,
            Math.min(outsideWidth, rowWidth(part.areas)),
            { minHeight: 96, outside: true, sayOf, sizes },
          ),
      });
      outside = under.group;
      bottom = under.bottom;
    }

    // The areas on no floor stand beside the house, on the same ground, like
    // a garden and a garage. Below it, once they do not fit in the column,
    // and always with something outside: the column is Outside's, as in the
    // picture of the whole home.
    let looseHead: Layout["looseHead"];
    const loose = split.loose;
    if (loose.length > 0) {
      const probe: PlacedTile[] = [];
      const columnHeight = loose.reduce(
        (sum, area, index) =>
          sum +
          (index > 0 ? GAP : 0) +
          storey(probe, [area], 0, 0, COLUMN_WIDTH, {
            minHeight: 84,
            sayOf,
            sizes,
          }),
        0,
      );
      const columnTop = ground - 14 - columnHeight;
      const headTop = columnTop - LOOSE_HEAD - 8;

      if (split.outside.length === 0 && headTop >= roomAbove) {
        let at = columnTop;
        for (const area of loose) {
          at +=
            storey(tiles, [area], columnX, at, COLUMN_WIDTH, {
              minHeight: 84,
              outside: true,
              sayOf,
              sizes,
            }) + GAP;
        }
        looseHead = {
          x: columnX,
          y: headTop,
          width: COLUMN_WIDTH,
          height: LOOSE_HEAD,
          beside: true,
        };
        groundTo = columnX + COLUMN_WIDTH + 20;
      } else {
        const below = bottom + 50;
        looseHead = {
          x: x0 + 4,
          y: below - 22,
          width: inner,
          height: 16,
          beside: false,
        };
        bottom =
          below +
          storey(tiles, loose, x0 + 16, below, rowWidth(loose), {
            minHeight: 96,
            outside: true,
            sayOf,
            sizes,
          });
      }
    }

    lines.push(
      {
        d: `M${x0 - 26} ${eaves + 8}L${x0 + width / 2} ${apex}L${x0 + width + 26} ${eaves + 8}`,
        kind: "roof",
      },
      { d: `M${x0} ${eaves}V${ground}H${x0 + width}V${eaves}`, kind: "wall" },
      { d: `M40 ${ground}H${groundTo}`, kind: "ground" },
    );

    const right = Math.max(
      groundTo,
      corner ? corner.x + corner.width + 20 : 0,
      x0 + width + 60,
    );
    return {
      shape: "house",
      width: right,
      // The corner hangs beside the house, and can reach below its ground.
      height:
        Math.max(bottom, corner ? corner.y + corner.height : 0) + AIR_UNDER,
      tiles,
      rails,
      lines,
      ghost: { x: x0 + width / 2 - 23, y: apex - 40, size: 46 },
      corner,
      looseHead,
      noFloors: undefined,
      emptyFloors,
      ...(apart ? { nothingInside, outside } : {}),
    };
  };

  // Beside the house when it fits, see `besideOrUnder`. The house keeps its
  // width here: a column beside it makes the picture wider, never the house
  // narrower.
  const besideFirst =
    apart && !options.outsideUnder && split.outside.length > 0;
  return besideFirst ? besideOrUnder(draw) : draw(false)!;
};

/** One roof: a card with a soft ridge, floors as shelves. For one floor or none. */
const layoutRoof = (
  home: Home,
  sayOf: SayOf,
  sizes: Sizes,
  options: HomeOptions,
): Layout => {
  const x0 = HOUSE_X;
  const width = HOUSE_WIDTH;
  const inner = width - 36;
  const ridge = 104;
  const rise = 26;
  const tiles: PlacedTile[] = [];
  const rails: Rail[] = [];
  const lines: Line[] = [];
  const emptyFloors: Layout["emptyFloors"] = [];
  const nothingInside: NonNullable<Layout["nothingInside"]> = [];

  // Without floors, every area inside is under the roof, and none is left
  // on no floor. A roof always has a shelf, also when its one floor is
  // marked outside with nothing on it.
  const apart = options.outsideBeside === true;
  const split = apartOf(home, apart);
  const floors: FloorPart[] =
    split.storeys.length > 0
      ? split.storeys
      : [{ floor: undefined, areas: [] }];
  const loose = split.loose;

  const first = ridge + rise + 26;
  let y = first;
  floors.forEach(({ floor, areas }, index) => {
    let height = 118;
    if (areas.length > 0) {
      height = storey(tiles, areas, x0 + 18, y, inner, {
        minHeight: 118,
        sayOf,
        sizes,
      });
    } else if (apart && saysNothingInside(split, floor)) {
      nothingInside.push({ x: x0 + 18, y, width: inner, height, floor });
    } else if (floor) {
      emptyFloors.push({ x: x0 + 18, y, width: inner, height, floor });
    }
    if (floor) {
      rails.push({ floor, y: y + height / 2 });
    }
    y += height + 16;
    if (index < floors.length - 1) {
      lines.push({
        d: `M${x0 + 18} ${y - 8}H${x0 + width - 18}`,
        kind: "shelf",
      });
    }
  });
  const bottom = y + 2;
  const radius = 18;
  lines.unshift({
    d:
      `M${x0} ${ridge + rise}L${x0 + width / 2} ${ridge}L${x0 + width} ${ridge + rise}` +
      `V${bottom - radius}Q${x0 + width} ${bottom} ${x0 + width - radius} ${bottom}` +
      `H${x0 + radius}Q${x0} ${bottom} ${x0} ${bottom - radius}Z`,
    kind: "card",
  });

  const columnX = x0 + width + 24;
  const corner =
    home.noRoom.length > 0
      ? {
          x: columnX,
          y: first,
          width: COLUMN_WIDTH,
          height: sizes.corner(home.noRoom.length),
        }
      : undefined;

  let end = bottom;
  let noFloors: Box | undefined;
  let looseHead: Layout["looseHead"];
  let outside: OutsideGroup | undefined;
  if (home.floors.length === 0) {
    noFloors = { x: x0 + 4, y: bottom + 14, width: width - 8, height: 16 };
    end = bottom + 34;
  }

  // Under the roof, in rows, before the areas on no floor. Never beside
  // it: a roof has no storeys tall enough to stand a column against, and
  // No room yet stands there already.
  if (split.outside.length > 0) {
    const outsideWidth = underWidth(inner, x0 + 18, options);
    const under = outsideUnder(split.outside, {
      x: x0 + 18,
      top: end + UNDER_GAP,
      width: outsideWidth,
      captionHeight,
      placeRows: (part, _, at) =>
        storey(
          tiles,
          part.areas,
          x0 + 18,
          at,
          Math.min(outsideWidth, rowWidth(part.areas)),
          { minHeight: 92, outside: true, sayOf, sizes },
        ),
    });
    outside = under.group;
    end = under.bottom;
  }

  if (loose.length > 0) {
    const below = end + 34;
    looseHead = {
      x: x0 + 4,
      y: below - 20,
      width: width - 8,
      height: 16,
      beside: false,
    };
    end =
      below +
      storey(tiles, loose, x0, below, rowWidth(loose), {
        minHeight: 92,
        outside: true,
        sayOf,
        sizes,
      });
  }

  return {
    shape: "roof",
    width: Math.max(x0 + width + 60, corner ? corner.x + corner.width + 20 : 0),
    height: Math.max(end, corner ? corner.y + corner.height : 0) + AIR_UNDER,
    tiles,
    rails,
    lines,
    ghost: { x: x0 + width / 2 - 23, y: ridge - 40, size: 46 },
    corner,
    looseHead,
    noFloors,
    emptyFloors,
    ...(apart ? { nothingInside, outside } : {}),
  };
};

/** Which shape a home gets: the house takes two floors or more. */
export const shapeOf = (home: Home): Shape =>
  home.floors.length >= 2 ? "house" : "roof";

/** The squares of Rooms. */
const SQUARES: Sizes = { tile: tileHeight, corner: cornerHeight };

/**
 * Which measurement of what a tile says this is: of which area, saying
 * what, at which width. One area can be drawn at two widths, like a garden
 * beside the house or below it, and a height is only of its own sentence.
 */
export const saidKey = (
  area: string,
  say: string | undefined,
  width: number,
): string => JSON.stringify([area, say ?? "", width]);

/** The area and the sentence a measurement is of, without its width. */
const saidOf = (key: string): string => {
  const [area, say] = JSON.parse(key) as [string, string, number];
  return JSON.stringify([area, say]);
};

/**
 * What the page knows of how tall each sentence is, after measuring the
 * tiles drawn now. Undefined when nothing changed: laying the house out
 * again ends there. Kept per width, also the ones not drawn right now: a
 * garden measured too tall beside the house stays below it, and is not
 * put back beside it by how tall it is below. An area that is gone, or
 * says something else now, takes the heights of what it said along: a
 * shorter warning may fit beside the house again.
 */
export const nextSaid = (
  now: ReadonlyMap<string, number>,
  measured: readonly (readonly [string, number])[],
  tiles: readonly PlacedTile[],
): Map<string, number> | undefined => {
  const saying = new Set(
    tiles.map((tile) => saidOf(saidKey(tile.area.id, tile.say, tile.width))),
  );
  const kept = [...now].filter(([key]) => saying.has(saidOf(key)));
  // Forgetting is a change too: else a warning said again later would be
  // laid out on the height it had before.
  const forgot = kept.length < now.size;
  if (!forgot && !measured.some(([key, height]) => now.get(key) !== height)) {
    return undefined;
  }

  return new Map([...kept, ...measured]);
};

/**
 * The squares of Rooms, with what each tile says as tall as the page
 * measured it, by area and width. A tile's width never depends on its own
 * height, but where an area on no floor goes does: beside the house, at
 * the column's width, or below it, wider. A height measured at one width
 * is never taken for the other, or the two would push it back and forth.
 */
export const squaresSaid = (said: ReadonlyMap<string, number>): Sizes => ({
  tile: (area, width, say) =>
    tileHeight(area, width, say, said.get(saidKey(area.id, say, width))),
  corner: cornerHeight,
});

/** Where everything of this home goes. */
export const layoutHome = (
  home: Home,
  sayOf: SayOf,
  sizes: Sizes = SQUARES,
  options: HomeOptions = {},
): Layout =>
  shapeOf(home) === "house"
    ? layoutHouse(home, sayOf, sizes, options)
    : layoutRoof(home, sayOf, sizes, options);
