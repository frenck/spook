/**
 * X-ray inside one area: what is drawn, and where.
 *
 * Two steps, both plain functions of what they get, so the same room gives
 * the same picture every time:
 *
 * - `readRoom` turns the answer of `spook/xray/area` into what the picture
 *   shows: the devices in groups by what they are, a twin once, and a door
 *   for every other room a link goes to.
 * - `layoutRoom` puts all of it somewhere: the groups in the room, in one
 *   fixed order, and the doors beside it.
 *
 * Like the whole home (`xray.ts`), nothing here measures text in the
 * browser: widths come from the length of a name. What the page measured
 * once it was drawn is handed in, like the chips of entities.
 */
import type {
  XrayArea,
  XrayAreaDevice,
  XrayAreaEntity,
  XrayLink,
} from "@spook/shared/websocket/xray-area";
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { markOf, withTwins, type Mark } from "./xray";
import { textLines } from "./text-lines";

/**
 * The groups of a room, in the order they are drawn. A hub is a hub, whatever
 * else it is: the devices behind it make it one.
 */
export const GROUPS = [
  "lights",
  "media",
  "climate",
  "covers",
  "security",
  "appliances",
  "switches",
  "sensors",
  "hubs",
  "other",
] as const;

export type GroupKey = (typeof GROUPS)[number];

/** What a device is, by its main domain, and the group it goes in. */
const GROUP_OF_DOMAIN: Readonly<Record<string, GroupKey>> = {
  light: "lights",
  media_player: "media",
  remote: "media",
  climate: "climate",
  water_heater: "climate",
  fan: "climate",
  humidifier: "climate",
  cover: "covers",
  valve: "covers",
  lock: "security",
  alarm_control_panel: "security",
  siren: "security",
  camera: "security",
  vacuum: "appliances",
  lawn_mower: "appliances",
  switch: "switches",
  binary_sensor: "sensors",
  sensor: "sensors",
};

export const groupOf = (device: Pick<XrayAreaDevice, "kind" | "domain">) =>
  device.kind === "hub"
    ? "hubs"
    : (GROUP_OF_DOMAIN[device.domain ?? ""] ?? "other");

/** A physical thing in the room, drawn as one tile. */
export interface RoomDevice {
  id: string;
  name: string;
  /** What the thing is: a hub when any of its twins here is one. */
  kind: string;
  /**
   * What the thing is, its device class and the icon somebody gave it: from
   * one of its twins, the way `withTwins` picks it.
   */
  domain: string | null;
  device_class: string | null;
  icon: string | null;
  mark: Mark;
  group: GroupKey;
  /** How full its emptiest battery is, of all its twins, when it says. */
  battery: number | null;
  /** Whether a battery of it is low, of any of its twins. */
  low: boolean;
  /** How many integrations see this thing: one, unless it has twins. */
  integrations: number;
  /** For a hub: how many devices connect through it, here and elsewhere. */
  behind: number;
  /** The device that stands for the thing. */
  device: XrayAreaDevice;
  /** The other devices in this room that are the same thing. */
  twins: XrayAreaDevice[];
  /** The main entities of the thing, of all its twins in this room. */
  entities: XrayAreaEntity[];
}

/**
 * A group of devices in a room. Rooms groups them by what they are; a lens
 * can group them its own way, with keys of its own.
 */
export interface RoomGroup<Key extends string = GroupKey> {
  key: Key;
  devices: RoomDevice[];
  /** At least this wide, for a name on its border longer than most. */
  minWidth?: number;
}

/** One sentence about the links of a door. */
export interface DoorLine {
  /**
   * Which sentence: a device there through a hub here, a device here
   * through a hub there, a part of a device there, the same thing there.
   */
  kind: "there_through" | "here_through" | "part_of" | "same_thing";
  /** The devices it is about, on the side that is many. */
  devices: string[];
  /** The one device the others link to. */
  to: string;
}

/** A way out of the room, to one other area or to No room yet. */
export interface Door {
  /** The other area, null for No room yet. */
  area: string | null;
  lines: DoorLine[];
  /** The devices in this room it links, to draw its line from. */
  inside: string[];
}

export interface Room {
  groups: RoomGroup[];
  /** Every device of the answer by ID, twins and services too. */
  devices: Map<string, XrayAreaDevice>;
  /** The tile of a device, by the ID of any of its twins here. */
  tileOf: Map<string, RoomDevice>;
  /** How many things are drawn. */
  count: number;
  /** Entities in the room while their device is elsewhere, or has none. */
  loose: XrayAreaEntity[];
  doors: Door[];
  /** The things that more than one integration sees. */
  twins: RoomDevice[];
  /** Services in the room, like a weather forecast. Not drawn. */
  services: XrayAreaDevice[];
}

/** By name, and by ID for two of the same name: the same order every time. */
const byName = (first: RoomDevice, second: RoomDevice) =>
  first.name.localeCompare(second.name) || first.id.localeCompare(second.id);

const entitiesByName = (first: XrayAreaEntity, second: XrayAreaEntity) =>
  first.name.localeCompare(second.name) ||
  first.entity_id.localeCompare(second.entity_id);

/** Entities once each, the first one of an ID kept. */
const onceEach = (entities: XrayAreaEntity[]): XrayAreaEntity[] => {
  const seen = new Set<string>();
  return entities.filter((entity) => {
    if (seen.has(entity.entity_id)) {
      return false;
    }
    seen.add(entity.entity_id);
    return true;
  });
};

/**
 * The doors of a room: one per other area a link goes to, null for no room.
 * Each says what goes through it in as few sentences as it can.
 */
const readDoors = (links: readonly XrayLink[]): Door[] => {
  const doors = new Map<string | null, Map<string, DoorLine>>();
  const inside = new Map<string | null, Set<string>>();

  for (const link of links) {
    const lines = doors.get(link.outside_area) ?? new Map<string, DoorLine>();
    doors.set(link.outside_area, lines);
    const here = link.outside === link.to ? link.from : link.to;
    inside.set(
      link.outside_area,
      (inside.get(link.outside_area) ?? new Set()).add(here),
    );

    // A link goes from the device that connects through, is part of, or is
    // the same as the one it goes to. The sentences gather the first, per
    // the one they go to: four lights through the one bridge.
    let kind: DoorLine["kind"];
    if (link.kind === "through") {
      kind = link.outside === link.from ? "there_through" : "here_through";
    } else {
      kind = link.kind;
    }
    const key = `${kind}:${link.to}`;
    const line = lines.get(key) ?? { kind, devices: [], to: link.to };
    if (!line.devices.includes(link.from)) {
      line.devices.push(link.from);
    }
    lines.set(key, line);
  }

  // By ID, not by the order of the links: the same room says the same.
  const sorted = (ids: Iterable<string>) =>
    [...ids].sort((first, second) => first.localeCompare(second));
  return [...doors].map(([area, lines]) => ({
    area,
    lines: [...lines]
      .sort(([first], [second]) => first.localeCompare(second))
      .map(([, line]) => ({ ...line, devices: sorted(line.devices) })),
    inside: sorted(inside.get(area) ?? []),
  }));
};

/**
 * What the picture shows of one room. The doors come in the order the user
 * keeps the areas in, and No room yet last.
 */
export const readRoom = (answer: XrayArea, overview?: XrayOverview): Room => {
  const devices = new Map(answer.devices.map((device) => [device.id, device]));

  // A twin is drawn once, as the device that stands for the thing. One whose
  // leader is in another room is that room's to draw: its link here says so.
  const twinsOf = new Map<string, XrayAreaDevice[]>();
  for (const device of answer.devices) {
    if (device.twin_of !== null && devices.has(device.twin_of)) {
      twinsOf.set(device.twin_of, [
        ...(twinsOf.get(device.twin_of) ?? []),
        device,
      ]);
    }
  }

  // Devices behind a hub, in this room and elsewhere.
  const behind = new Map<string, Set<string>>();
  const addBehind = (hub: string, device: string) =>
    behind.set(hub, (behind.get(hub) ?? new Set()).add(device));
  for (const device of answer.devices) {
    if (device.hub !== null) {
      addBehind(device.hub, device.id);
    }
  }
  for (const link of answer.links) {
    if (link.kind === "through") {
      addBehind(link.to, link.from);
    }
  }

  // A twin in a room of its own elsewhere is not in the answer, but its
  // battery is the thing's battery. The overview has every device.
  const twinsElsewhere = new Map<string, XrayDevice[]>();
  for (const device of overview?.devices ?? []) {
    if (
      device.twin_of !== null &&
      devices.has(device.twin_of) &&
      !devices.has(device.id)
    ) {
      twinsElsewhere.set(device.twin_of, [
        ...(twinsElsewhere.get(device.twin_of) ?? []),
        device,
      ]);
    }
  }

  const drawn = answer.devices
    .filter((device) => device.kind !== "service" && device.twin_of === null)
    .map((device): RoomDevice => {
      const twins = twinsOf.get(device.id) ?? [];
      const all = [device, ...twins];
      // What the thing does, read the way the whole home reads it: every
      // twin, here and elsewhere, so a room and the home never disagree.
      const thing = withTwins(device, [
        ...twins,
        ...(twinsElsewhere.get(device.id) ?? []),
      ]);
      const low = thing.battery_low;
      // The twin that stands for the thing need not be the one that is the
      // hub: the thing is a hub when any of its twins here is.
      const kind = all.some((each) => each.kind === "hub")
        ? "hub"
        : device.kind;
      const behindAll = new Set(
        all.flatMap((each) => [...(behind.get(each.id) ?? [])]),
      );
      return {
        id: device.id,
        name: device.name,
        kind,
        domain: thing.domain,
        device_class: thing.device_class ?? null,
        icon: thing.icon,
        mark: markOf({ ...thing, kind }),
        group: groupOf({ kind, domain: thing.domain }),
        battery: thing.battery,
        low,
        integrations: 1 + device.same_as.length,
        behind: behindAll.size,
        device,
        twins,
        entities: onceEach(all.flatMap((each) => each.entities)),
      };
    });

  const groups = GROUPS.flatMap((key): RoomGroup[] => {
    const inGroup = drawn.filter((device) => device.group === key);
    return inGroup.length > 0 ? [{ key, devices: inGroup.sort(byName) }] : [];
  });

  const tileOf = new Map<string, RoomDevice>();
  for (const tile of drawn) {
    tileOf.set(tile.id, tile);
    for (const twin of tile.twins) {
      tileOf.set(twin.id, tile);
    }
  }

  const order = new Map(
    (overview?.areas ?? []).map((area, index) => [area.id, index]),
  );
  const doors = readDoors(answer.links).sort(
    (first, second) =>
      (first.area === null ? Infinity : (order.get(first.area) ?? order.size)) -
        (second.area === null
          ? Infinity
          : (order.get(second.area) ?? order.size)) ||
      (first.area ?? "").localeCompare(second.area ?? ""),
  );

  return {
    groups,
    devices,
    tileOf,
    count: drawn.length,
    loose: [...answer.entities].sort(entitiesByName),
    doors,
    twins: drawn.filter((tile) => tile.integrations > 1),
    services: answer.devices.filter(
      (device) => device.kind === "service" && device.twin_of === null,
    ),
  };
};

// ---------------------------------------------------------------------------
// Where everything goes.
// ---------------------------------------------------------------------------

/** A device's tile: its icon, its name in two lines, and a line under. */
export const TILE_WIDTH = 112;
export const TILE_HEIGHT = 116;
/** One line of a device's name under its icon, and how wide it may run. */
const NAME_LINE = 17;
const NAME_ROOM = TILE_WIDTH - 4 - 2 * 4;
/** The size of a device's name: 13 pixels, bold. */
const NAME_SIZE = 13;

/**
 * How tall the tiles of a room are: the room of `TILE_HEIGHT` takes a name
 * of two lines. A longer name wraps, never cut, and every tile of the room
 * grows along, so the rows stay rows. A lens that says more under a name
 * starts from its own height.
 */
export const roomTileHeight = (
  groups: readonly { devices: readonly { name: string }[] }[],
  height = TILE_HEIGHT,
): number => {
  const lines = Math.max(
    2,
    ...groups.flatMap((group) =>
      group.devices.map((device) =>
        textLines(device.name, NAME_SIZE, NAME_ROOM),
      ),
    ),
  );
  return height + (lines - 2) * NAME_LINE;
};

/** At most this many tiles next to each other in a group. */
export const MAX_COLUMNS = 4;
/** Between two groups, and between a group's border and its tiles. */
export const GAP = 22;
export const GROUP_PADDING = 12;
/** A group's name, over its tiles. */
export const GROUP_HEAD = 30;
/** Around the groups, inside the room's card, and its name over them. */
export const ROOM_PADDING = 22;
export const ROOM_HEAD = 58;
/** How wide a row of groups gets before the next group goes below. */
export const ROOM_INNER_MAX = 980;
/** Where the room starts in the picture. */
export const ROOM_X = 24;
export const ROOM_Y = 24;
/** The doors stand in a column right of the room. */
export const DOOR_WIDTH = 230;
export const DOOR_GAP = 16;
/** The width of a character of a sentence on a door, roughly. */
const DOOR_CHARACTER = 6.6;
/** The width of a character on an entity's chip, roughly. */
const CHIP_CHARACTER = 7.2;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedTile {
  device: RoomDevice;
  /** The middle of its icon. */
  x: number;
  y: number;
}

export interface PlacedGroup<Key extends string = GroupKey> extends Box {
  group: RoomGroup<Key>;
  tiles: PlacedTile[];
}

export interface PlacedDoor extends Box {
  door: Door;
}

/** A row of chips, for the entities of a device or the loose ones. */
export interface PlacedChips extends Box {
  entities: XrayAreaEntity[];
}

export interface RoomLayout<Key extends string = GroupKey> {
  width: number;
  height: number;
  room: Box;
  groups: PlacedGroup<Key>[];
  /** The entities placed here without their device, under the groups. */
  loose: PlacedChips | undefined;
  /** The main entities of the open device, at the bottom of the room. */
  open: PlacedChips | undefined;
  doors: PlacedDoor[];
  /** Lines from the open device to the doors it goes through. */
  lines: { d: string; kind: "door" }[];
  /** Where a tile is, by the ID of any of its twins here. */
  tiles: Map<string, PlacedTile>;
}

/**
 * What a door says, in the language of the moment, to know its height by.
 * Given by the page.
 */
export type DoorWords = (door: Door) => string;

const columnsOf = (group: RoomGroup<string>) =>
  Math.min(MAX_COLUMNS, group.devices.length);

/** The narrowest a group is: room for its name on its border. */
export const GROUP_MIN_WIDTH = 200;

const naturalWidth = (group: RoomGroup<string>) =>
  Math.min(
    ROOM_INNER_MAX,
    Math.max(
      GROUP_MIN_WIDTH,
      group.minWidth ?? 0,
      columnsOf(group) * TILE_WIDTH + 2 * GROUP_PADDING,
    ),
  );

const groupHeight = (group: RoomGroup<string>, tileHeight: number) =>
  GROUP_HEAD +
  Math.ceil(group.devices.length / columnsOf(group)) * tileHeight +
  GROUP_PADDING;

/**
 * How tall the page drew the chips, without the head over them. A chip says
 * the state of its entity too, live and in the language of the moment, so
 * only the page knows how they wrap.
 */
export interface DrawnChips {
  /** The entities placed here without their device. */
  loose?: number;
  /** The entities of the open device. */
  open?: number;
}

/**
 * The height of chips flowing in lines this wide: a first guess by their
 * names, until the page drew them.
 */
const guessChips = (entities: readonly XrayAreaEntity[], width: number) => {
  let lines = 1;
  let used = 0;
  for (const entity of entities) {
    const chip = Math.min(width, 44 + CHIP_CHARACTER * entity.name.length);
    if (used > 0 && used + 8 + chip > width) {
      lines++;
      used = 0;
    }
    used += (used > 0 ? 8 : 0) + chip;
  }
  return lines * 40 - 8;
};

/** Groups in rows, in their order, as many next to each other as fit. */
const rowsOf = <Key extends string>(
  groups: readonly RoomGroup<Key>[],
): RoomGroup<Key>[][] => {
  const rows: RoomGroup<Key>[][] = [];
  let row: RoomGroup<Key>[] = [];
  let width = 0;
  for (const group of groups) {
    const next = naturalWidth(group);
    if (row.length > 0 && width + GAP + next > ROOM_INNER_MAX) {
      rows.push(row);
      row = [];
      width = 0;
    }
    width += (row.length > 0 ? GAP : 0) + next;
    row.push(group);
  }
  if (row.length > 0) {
    rows.push(row);
  }
  return rows;
};

const rowWidth = (row: readonly RoomGroup<string>[]) =>
  row.reduce((sum, group) => sum + naturalWidth(group), 0) +
  GAP * (row.length - 1);

/** The height of a door: its name, what it says, and the way in. */
const doorHeight = (words: string) =>
  14 +
  22 +
  Math.max(1, Math.ceil((words.length * DOOR_CHARACTER) / (DOOR_WIDTH - 28))) *
    17 +
  8 +
  20 +
  14;

/** What a room needs to be laid out: its groups, loose entities and doors. */
export interface RoomToLay<Key extends string = GroupKey> {
  groups: readonly RoomGroup<Key>[];
  loose: XrayAreaEntity[];
  doors: Door[];
}

/**
 * Where everything of this room goes. With a device open, its entities get
 * a row at the bottom of the room, so nothing else moves.
 *
 * `tileHeight` is the room a tile takes down, for a lens that says more
 * under a name. `drawnChips` is how tall the page drew the chips.
 */
/** Where a device or a door starts and ends across the room. */
export interface Span {
  start: number;
  end: number;
}

/**
 * The devices and doors of a room past the right edge of a box this wide,
 * not whole in view at this view, left first. One cut by the edge counts:
 * its end is out of view. At 12 pixels a room can be wider than a phone,
 * and these are what More to the right leads to.
 */
export const pastTheEdge = (
  layout: Pick<RoomLayout<string>, "tiles" | "doors">,
  view: { x: number; scale: number },
  width: number,
): Span[] => {
  if (width === 0) {
    return [];
  }
  const half = TILE_WIDTH / 2;
  return [
    // A device with twins is in the map once for each: count it once.
    ...[...new Set(layout.tiles.values())].map((tile) => ({
      start: tile.x - half,
      end: tile.x + half,
    })),
    ...layout.doors.map((door) => ({
      start: door.x,
      end: door.x + door.width,
    })),
  ]
    .filter((span) => view.x + span.end * view.scale > width + 0.5)
    .sort((one, other) => one.start - other.start);
};

export const layoutRoom = <Key extends string = GroupKey>(
  room: RoomToLay<Key>,
  doorWords: DoorWords,
  openId?: string,
  tileHeight = TILE_HEIGHT,
  openLead = 0,
  drawnChips: DrawnChips = {},
): RoomLayout<Key> => {
  const rows = rowsOf(room.groups);
  // Wide enough for the widest row, and for the chips of a few entities.
  const inner = Math.max(
    2 * TILE_WIDTH + 2 * GROUP_PADDING,
    ...rows.map(rowWidth),
    room.loose.length > 0 ? Math.min(ROOM_INNER_MAX, 520) : 0,
  );

  const groups: PlacedGroup<Key>[] = [];
  const tiles = new Map<string, PlacedTile>();
  let y = ROOM_Y + ROOM_HEAD;
  for (const row of rows) {
    // Every row as wide as the room: the room left over is spread by width.
    const stretch =
      (inner - GAP * (row.length - 1)) /
      (rowWidth(row) - GAP * (row.length - 1));
    const height = Math.max(
      ...row.map((group) => groupHeight(group, tileHeight)),
    );
    let x = ROOM_X + ROOM_PADDING;
    for (const group of row) {
      const width = naturalWidth(group) * stretch;
      const columns = columnsOf(group);
      const step = (width - 2 * GROUP_PADDING) / columns;
      const placed: PlacedTile[] = group.devices.map((device, index) => ({
        device,
        x: x + GROUP_PADDING + step * (index % columns) + step / 2,
        y: y + GROUP_HEAD + Math.floor(index / columns) * tileHeight + 30,
      }));
      for (const tile of placed) {
        tiles.set(tile.device.id, tile);
        for (const twin of tile.device.twins) {
          tiles.set(twin.id, tile);
        }
      }
      groups.push({ group, tiles: placed, x, y, width, height });
      x += width + GAP;
    }
    y += height + GAP;
  }

  const left = ROOM_X + ROOM_PADDING;
  const chipsWidth = inner - 2 * GROUP_PADDING;
  let loose: PlacedChips | undefined;
  if (room.loose.length > 0) {
    const chips = drawnChips.loose ?? guessChips(room.loose, chipsWidth);
    const height = GROUP_HEAD + chips + GROUP_PADDING;
    loose = { entities: room.loose, x: left, y, width: inner, height };
    y += height + GAP;
  }

  // The picture keeps the room for the tallest open device, open or not.
  // A picture that grows makes the view fit it again, and every tile would
  // jump on a select.
  // A lens with words for the open device puts them over its chips,
  // `openLead` tall with the head: then a device without entities opens too.
  const openHeight = (tile: PlacedTile, drawn?: number) => {
    const { entities } = tile.device;
    if (entities.length === 0) {
      return openLead > 0 ? openLead + GROUP_PADDING - 8 + GAP : 0;
    }
    const chips = drawn ?? guessChips(entities, chipsWidth);
    return (openLead || GROUP_HEAD) + chips + GROUP_PADDING + GAP;
  };
  const reserved = Math.max(
    0,
    ...[...tiles.values()].map((tile) => openHeight(tile)),
  );
  const bottomOpen = y + reserved - GAP + ROOM_PADDING;

  const lines: RoomLayout<Key>["lines"] = [];
  const openTile = openId === undefined ? undefined : tiles.get(openId);
  let open: PlacedChips | undefined;
  if (openTile && (openTile.device.entities.length > 0 || openLead > 0)) {
    const entities = openTile.device.entities;
    const height = openHeight(openTile, drawnChips.open) - GAP;
    open = { entities, x: left, y, width: inner, height };
    y += height + GAP;
  }

  const bottom = y - GAP + ROOM_PADDING;
  const roomBox: Box = {
    x: ROOM_X,
    y: ROOM_Y,
    width: inner + 2 * ROOM_PADDING,
    height: bottom - ROOM_Y,
  };

  const doorX = roomBox.x + roomBox.width + 40;
  const doors: PlacedDoor[] = [];
  let doorY = ROOM_Y + ROOM_HEAD;
  for (const door of room.doors) {
    const height = doorHeight(doorWords(door));
    doors.push({ door, x: doorX, y: doorY, width: DOOR_WIDTH, height });
    doorY += height + DOOR_GAP;
  }

  // The open device's links out: a line to every door it goes through.
  // Out of its group the short way, along the gap between the rows of
  // groups, where no tile is, and out of the room to the door.
  const group = groups.find((placed) =>
    placed.tiles.some((tile) => tile === openTile),
  );
  if (openTile && group) {
    const ids = new Set([
      openTile.device.id,
      ...openTile.device.twins.map((twin) => twin.id),
    ]);
    const firstRow = openTile.y === group.tiles[0]?.y;
    const lastRow = openTile.y === group.tiles[group.tiles.length - 1]?.y;
    const down = lastRow && !firstRow;
    // Clear of the names of the groups, which sit on their top border.
    const gapY = down ? group.y + group.height + 7 : group.y - 15;
    const turn = down ? 10 : -10;
    let start: string;
    if (firstRow || lastRow) {
      // Nothing above the first row, nothing below the last: straight out.
      const fromY = down ? openTile.y + 26 : openTile.y - 26;
      start =
        `M${openTile.x} ${fromY}V${gapY - turn}` +
        `Q${openTile.x} ${gapY} ${openTile.x + 10} ${gapY}`;
    } else {
      // Tiles above and below: aside first, to the narrow way between this
      // column and the next, and up that.
      const columns = columnsOf(group.group);
      const step = (group.width - 2 * GROUP_PADDING) / columns;
      const aside = openTile.x + step / 2;
      start =
        `M${openTile.x + 26} ${openTile.y}H${aside - 10}` +
        `Q${aside} ${openTile.y} ${aside} ${openTile.y - 10}` +
        `V${gapY + 10}` +
        `Q${aside} ${gapY} ${aside + 10} ${gapY}`;
    }
    const roomRight = roomBox.x + roomBox.width;
    for (const placed of doors) {
      if (placed.door.inside.some((id) => ids.has(id))) {
        const toY = placed.y + placed.height / 2;
        lines.push({
          d:
            start +
            `H${roomRight}` +
            `C${roomRight + 24} ${gapY} ${doorX - 24} ${toY} ${doorX - 4} ${toY}`,
          kind: "door",
        });
      }
    }
  }

  return {
    width:
      doors.length > 0
        ? doorX + DOOR_WIDTH + 24
        : roomBox.x + roomBox.width + 24,
    height: Math.max(bottom, bottomOpen, doorY - DOOR_GAP) + 24,
    room: roomBox,
    groups,
    loose,
    open,
    doors,
    lines,
    tiles,
  };
};
