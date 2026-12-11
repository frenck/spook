/**
 * Where the Connections lens draws one floor: its rooms side by side, each
 * device a named icon, and the lines between them.
 *
 * Who passes others on sits on one lane through every room, so the trunks
 * run straight across the floor. Under the lane hang the devices with a
 * line here, each as near the device it goes through as there is room;
 * above it what draws no line, like Wi-Fi. Home Assistant ends the lane
 * of the room where most networks reach it. Each room is as tall as what
 * is in it.
 *
 * A line never runs through a name or an icon. It leaves a device by its
 * side, runs along the gaps between the columns and between the rows, and
 * comes into the other device by its side. A way to another floor leaves
 * its room through the top or the bottom, clear of the room's name.
 *
 * Over the rooms a strip for the floors above, under them one for the
 * floors below, then a band for what has no floor and for each node
 * without a device.
 *
 * Plain functions of what they get, like the rest of X-ray.
 */
import { characterWidth, textLines } from "./text-lines";
import type { DrawnArea } from "./xray";
import type { ConnectedDevice } from "./xray-connections";
import type {
  FloorConnections,
  FloorLine,
  FloorNode,
} from "./xray-connections-floor";
import { carriesOthers } from "./xray-connections-floor";
import type {
  DrawnLine,
  DrawnTrunk,
  LineEnd,
} from "./xray-connections-drawing";

/** A device's place: its icon, with its name under it. */
const SLOT_WIDTH = 120;
const SLOT_HEIGHT = 112;
/** The widest a name gets: what is left of its slot is a gap for lines. */
export const NAME_WIDTH = 96;
/** The side of a device's icon. */
export const FLOOR_ICON = 46;
const HALF_ICON = FLOOR_ICON / 2;
/** From the top of a slot to the middle of its icon. */
const ICON_MIDDLE = 33;
/** From the top of a slot to the middle of the gap over it. */
const GAP_OVER = -5;
/**
 * Inside a room, left and right of its slots, and under them. A line in
 * the gap at the side of a room stays clear of its border.
 */
const ROOM_INSET = 22;
/** The name of a room, over its slots: on one line. */
const ROOM_HEAD = 50;
/** The name of a room: its size, and each line more when it wraps. */
const ROOM_NAME_SIZE = 15;
const ROOM_NAME_LINE = 20;
/** Beside the name: the room's padding, the icon, and a gap on both sides. */
const ROOM_NAME_BESIDE = 2 * 14 + 18 + 2 * 8;
/** Right of the name, for another room on a room's picture. */
const ROOM_NAME_ARROW = 18;
const ROOM_GAP = 14;
/** At most this many slots side by side in a room, besides its lane. */
const MOST_COLUMNS = 3;
/** At least: words that wrap make a strip or the band taller, see `FloorSizes`. */
export const STRIP_HEIGHT = 52;
const BAND_HEIGHT = 92;
/** The room every line along the channel under the rooms gets. */
const TRACK = 9;
const TRACK_PAD = 12;
/**
 * On a room's picture, between the cards and the channel: the count of a
 * line to another room sits there, on the part of the line that is its own.
 */
const COUNT_PAD = 40;
const BAND_WIDTH = 470;
const GAP = 22;
/**
 * Whether a line shows how many lean on it: more than one, or a device here
 * that carries another but not itself. One coming in from elsewhere is that
 * device's own way, nothing to count. Bluetooth is heard, not carried.
 */
export const showsCount = (line: FloorLine): boolean =>
  line.protocol !== "bluetooth" &&
  (line.behind.length > 1 ||
    (line.from.kind === "device" && carriesOthers(line)));

/** How far aside a next line between the same two devices goes. */
const PAIR_ASIDE = 7;
/** Between the strip above and the rooms, with a count on a way up. */
const UP_GAP = 48;
/** How round a line turns a corner. */
const BEND = 12;
/** Lines in one gap, a little apart, so each can be followed. */
const SPREAD = 3.5;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlacedRoom extends Box {
  area: DrawnArea;
  count: number;
}

/** A device, placed: the middle of its icon. */
export interface PlacedDevice {
  device: ConnectedDevice;
  x: number;
  y: number;
  /** On the lane: it passes others on, or a network reaches Home Assistant there. */
  lane: boolean;
}

/** A line, drawn in the look of every line of Connections. */
export interface PlacedLine extends DrawnLine<FloorLine> {
  /** Whether it shows how many lean on it. */
  counted: boolean;
  /** Where its count goes: in a gap, clear of every name. */
  middle: [number, number];
}

export interface PlacedNode extends Box {
  node: FloorNode;
  /** The middle of its icon, where its lines end. */
  at: [number, number];
}

export interface FloorPicture {
  width: number;
  height: number;
  rooms: PlacedRoom[];
  devices: PlacedDevice[];
  lines: PlacedLine[];
  /** A floor bundles nothing: the backend says two lines to a hub as one. */
  trunks: DrawnTrunk[];
  /** Home Assistant, beside where its network reaches it. */
  home: { x: number; y: number; to: string[] } | undefined;
  /** The ways from Home Assistant to where its networks reach it in its room. */
  homeLines: string[];
  /** The floors above, over the rooms, and below, under them. */
  above: Box | undefined;
  below: Box | undefined;
  loose: Box | undefined;
  nodes: PlacedNode[];
}

type Point = [number, number];

const byName = (one: ConnectedDevice, other: ConnectedDevice) =>
  one.name.localeCompare(other.name);

/** About as wide as a room's name, its icon and its count take, at 15 px. */
const headWidth = (name: string) => 16 + 24 + name.length * 8.4 + 44;

/**
 * How much taller than its one line the name of a room is, in a room this
 * wide. The room widens for its name, but only by a guess: one that does
 * not fit wraps, never cut with an ellipsis. Right of it is its count, or
 * the arrow to another room.
 */
const nameExtra = (name: string, width: number, count: number): number =>
  ROOM_NAME_LINE *
  (textLines(
    name,
    ROOM_NAME_SIZE,
    width -
      ROOM_NAME_BESIDE -
      Math.max(
        ROOM_NAME_ARROW,
        String(count).length * characterWidth("0", ROOM_NAME_SIZE),
      ),
  ) -
    1);

const round = (value: number) => value.toFixed(1);

/** Past the edge of an icon, where what a network says of a line goes. */
const OFF_EDGE = 6;

/**
 * The start of a line, its `from` end: just past it, along its first
 * stretch. A line leaves a device here at the edge of its icon.
 */
const endOf = (points: readonly Point[]): LineEnd => {
  const [start, next] = [points[0]!, points[1] ?? points[0]!];
  const dx = next[0] - start[0];
  const dy = next[1] - start[1];
  const length = Math.hypot(dx, dy) || 1;
  const along = Math.min(OFF_EDGE, length / 2);
  return {
    x: start[0] + (dx / length) * along,
    y: start[1] + (dy / length) * along,
    angle: (Math.atan2(dy, dx) * 180) / Math.PI,
  };
};

/**
 * A path through the points, with its corners rounded. Points on one line
 * are dropped, so a corner is always a turn.
 */
export const roundedPath = (points: Point[]): string => {
  const kept: Point[] = [];
  for (const point of points) {
    const last = kept[kept.length - 1];
    if (last && last[0] === point[0] && last[1] === point[1]) {
      continue;
    }
    const before = kept[kept.length - 2];
    if (
      before &&
      last &&
      ((before[0] === last[0] && last[0] === point[0]) ||
        (before[1] === last[1] && last[1] === point[1]))
    ) {
      kept[kept.length - 1] = point;
      continue;
    }
    kept.push(point);
  }

  let d = `M${round(kept[0]![0])} ${round(kept[0]![1])}`;
  for (let index = 1; index < kept.length; index++) {
    const [x, y] = kept[index]!;
    const next = kept[index + 1];
    if (!next) {
      d += `L${round(x)} ${round(y)}`;
      break;
    }
    const [px, py] = kept[index - 1]!;
    const inLength = Math.hypot(x - px, y - py);
    const outLength = Math.hypot(next[0] - x, next[1] - y);
    const bend = Math.min(BEND, inLength / 2, outLength / 2);
    const start: Point = [
      x - ((x - px) / inLength) * bend,
      y - ((y - py) / inLength) * bend,
    ];
    const end: Point = [
      x + ((next[0] - x) / outLength) * bend,
      y + ((next[1] - y) / outLength) * bend,
    ];
    d +=
      `L${round(start[0])} ${round(start[1])}` +
      `Q${round(x)} ${round(y)} ${round(end[0])} ${round(end[1])}`;
  }
  return d;
};

/**
 * How tall what says something on a floor is drawn: the strip of the floors
 * above, the one of those below, and the band under them. Its words wrap,
 * never cut off, so the page measures them and lays the floor out again.
 * Never less than the room the floor keeps for them.
 */
export interface FloorSizes {
  above?: number;
  below?: number;
  band?: number;
}

/** Lays one floor out. */
export const layoutFloor = (
  floor: FloorConnections,
  sizes: FloorSizes = {},
): FloorPicture => {
  const homeEnds = new Set(floor.homeEnds);
  const aboveHeight = Math.max(STRIP_HEIGHT, sizes.above ?? 0);
  const belowHeight = Math.max(STRIP_HEIGHT, sizes.below ?? 0);
  const bandHeight = Math.max(BAND_HEIGHT, sizes.band ?? 0);

  // The lane is the floor's main mesh: the network with the most hops
  // between two devices here. Its routers and where it reaches Home
  // Assistant sit on it; the routers of the others hang under it like any
  // device, so the trunk of the main mesh runs straight.
  const hops = new Map<string, number>();
  for (const line of floor.lines) {
    if (
      line.protocol !== "bluetooth" &&
      line.from.kind === "device" &&
      line.to.kind === "device"
    ) {
      hops.set(line.protocol, (hops.get(line.protocol) ?? 0) + 1);
    }
  }
  const main = [...hops].sort((one, other) => other[1] - one[1])[0]?.[0];
  const onLane = (device: ConnectedDevice) =>
    device.way === main && (device.passesOn || homeEnds.has(device.id));

  // Each device's own way in: the line it is the far end of.
  const ownLine = new Map<string, FloorLine>();
  for (const line of floor.lines) {
    if (line.from.kind !== "device") {
      continue;
    }
    const known = ownLine.get(line.from.id);
    // A way that tells routes before one that only hears.
    if (
      !known ||
      (known.protocol === "bluetooth" && line.protocol !== "bluetooth")
    ) {
      ownLine.set(line.from.id, line);
    }
  }
  const drawsLine = new Set(
    floor.lines.flatMap((line) =>
      [line.from, line.to].flatMap((end) =>
        end.kind === "device" ? [end.id] : [],
      ),
    ),
  );

  // Home Assistant goes in the room where most networks reach it: a
  // coordinator and a stick in the meter cupboard, not the border router
  // in the living room. The main mesh's own end counts most: Home
  // Assistant ends its lane.
  const endsIn = (room: (typeof floor.rooms)[number]) =>
    room.devices.filter((device) => homeEnds.has(device.id)).length +
    (room.devices.some((device) => homeEnds.has(device.id) && onLane(device))
      ? 10
      : 0);
  const homeRoom = floor.rooms.reduce<(typeof floor.rooms)[number] | undefined>(
    (best, room) =>
      endsIn(room) > 0 && (best === undefined || endsIn(room) >= endsIn(best))
        ? room
        : best,
    undefined,
  );

  const planned = floor.rooms.map((room) => {
    const lane = room.devices
      .filter((device) => onLane(device))
      .sort(
        (one, other) =>
          Number(homeEnds.has(one.id)) - Number(homeEnds.has(other.id)) ||
          byName(one, other),
      );
    const laneIndex = new Map(lane.map((device, index) => [device.id, index]));
    const rest = room.devices.filter((device) => !lane.includes(device));
    const above = rest.filter((device) => !drawsLine.has(device.id));

    // Under the lane, each by the device it goes through: those that go
    // through one in this room first, in the order of the lane, so they
    // hang under it. What goes elsewhere last, in the bottom row, so its
    // line leaves the room without crossing another device.
    const parentIn = (device: ConnectedDevice) => {
      const to = ownLine.get(device.id)?.to;
      return to?.kind === "device" ? laneIndex.get(to.id) : undefined;
    };
    const below = rest
      .filter((device) => drawsLine.has(device.id))
      .sort((one, other) => {
        const [a, b] = [parentIn(one), parentIn(other)];
        if (a === undefined || b === undefined) {
          return (
            Number(a === undefined) - Number(b === undefined) ||
            byName(one, other)
          );
        }
        return a - b || byName(one, other);
      });

    const laneSlots = lane.length + (room === homeRoom ? 1 : 0);
    const columns = Math.max(
      laneSlots,
      Math.ceil((headWidth(room.area.name) - 2 * ROOM_INSET) / SLOT_WIDTH),
      Math.min(MOST_COLUMNS, Math.max(above.length, below.length, 1)),
    );
    return {
      room,
      lane,
      above,
      below,
      columns,
      rowsAbove: Math.ceil(above.length / columns),
      rowsBelow: Math.ceil(below.length / columns),
      nameExtra: nameExtra(
        room.area.name,
        columns * SLOT_WIDTH + 2 * ROOM_INSET,
        room.devices.length,
      ),
    };
  });

  // Over the lane, the most any room needs: its rows above the lane, and
  // the lines its name wraps to.
  const overLane = Math.max(
    0,
    ...planned.map((plan) => plan.rowsAbove * SLOT_HEIGHT + plan.nameExtra),
  );
  // A way up with a count gets room for it between the strip and the rooms.
  const countedUp = floor.lines.some(
    (line) =>
      (line.from.kind === "above" || line.to.kind === "above") &&
      showsCount(line),
  );
  const top = floor.above ? aboveHeight + (countedUp ? UP_GAP : GAP) : 0;
  /** The top of the lane's row: every room's lane on it. */
  const laneTop = top + ROOM_HEAD + overLane;
  const rowTop = (row: number) => laneTop + row * SLOT_HEIGHT;

  const rooms: PlacedRoom[] = [];
  /** Per room: from its top to its first slot, under its name. */
  const headOf = new Map<PlacedRoom, number>();
  const devices: PlacedDevice[] = [];
  /** Per device: its room's box, to leave it by the top or the bottom. */
  const roomBox = new Map<string, PlacedRoom>();
  let home: FloorPicture["home"];
  let x = 0;
  for (const plan of planned) {
    const width = plan.columns * SLOT_WIDTH + 2 * ROOM_INSET;
    const head = ROOM_HEAD + plan.nameExtra;
    const roomTop = rowTop(-plan.rowsAbove) - head;
    const placed: PlacedRoom = {
      area: plan.room.area,
      count: plan.room.devices.length,
      x,
      y: roomTop,
      width,
      height: rowTop(1 + plan.rowsBelow) + ROOM_INSET - roomTop,
    };
    rooms.push(placed);
    headOf.set(placed, head);
    for (const device of plan.room.devices) {
      roomBox.set(device.id, placed);
    }
    const slotX = (column: number) =>
      x + ROOM_INSET + column * SLOT_WIDTH + SLOT_WIDTH / 2;

    const fill = (row: ConnectedDevice[], first: number) =>
      row.forEach((device, index) => {
        devices.push({
          device,
          x: slotX(index % plan.columns),
          y: rowTop(first + Math.floor(index / plan.columns)) + ICON_MIDDLE,
          lane: false,
        });
      });
    fill(plan.above, -plan.rowsAbove);
    fill(plan.below, 1);

    // The lane: right-aligned, so Home Assistant ends it at the room's side.
    const laneSlots = plan.lane.length + (plan.room === homeRoom ? 1 : 0);
    const first = plan.columns - laneSlots;
    plan.lane.forEach((device, index) => {
      devices.push({
        device,
        x: slotX(first + index),
        y: laneTop + ICON_MIDDLE,
        lane: true,
      });
    });
    if (plan.room === homeRoom) {
      home = { x: slotX(plan.columns - 1), y: laneTop + ICON_MIDDLE, to: [] };
    }
    x += width + ROOM_GAP;
  }
  const roomsWidth = Math.max(0, x - ROOM_GAP);
  const roomsBottom = Math.max(
    top,
    ...rooms.map((room) => room.y + room.height),
  );

  const at = new Map(devices.map((placed) => [placed.device.id, placed]));
  /** The row a device is on: 0 is the lane, under it 1 and on. */
  const rowOf = (y: number) =>
    Math.round((y - ICON_MIDDLE - laneTop) / SLOT_HEIGHT);
  /** The middle of the gap over a row. */
  const gapOver = (row: number) => rowTop(row) + GAP_OVER;
  /** Taken spots on a row, to see whether a straight line is clear. */
  const onRow = new Map<number, number[]>();
  for (const placed of devices) {
    const row = rowOf(placed.y);
    onRow.set(row, [...(onRow.get(row) ?? []), placed.x]);
  }
  if (home) {
    onRow.set(0, [...(onRow.get(0) ?? []), home.x]);
  }

  // Where a way out leaves a room: right of its name, left of its count.
  // A name that wraps leaves no room there: past the count, then.
  const doorOf = (room: PlacedRoom, near: number) => {
    const low =
      room.x + Math.min(headWidth(room.area.name) - 44, room.width - 60);
    const high = room.x + room.width - 44;
    return low <= high && headOf.get(room) === ROOM_HEAD
      ? Math.min(Math.max(near, low), high)
      : room.x + room.width - 8;
  };

  let spread = 0;
  const nextOffset = () => ((spread++ % 3) - 1) * SPREAD;

  /** The room a spot is in, by the device there. */
  const roomAt = new Map<string, PlacedRoom>();
  for (const placed of devices) {
    roomAt.set(`${placed.x}:${placed.y}`, roomBox.get(placed.device.id)!);
  }
  if (home && homeRoom) {
    const room = rooms.find((each) => each.area === homeRoom.area);
    if (room) {
      roomAt.set(`${home.x}:${home.y}`, room);
    }
  }

  /** Whether nothing stands between two spots on one row. */
  const clearOnRow = ([fx, fy]: Point, [tx, ty]: Point) => {
    const row = rowOf(fy);
    if (row !== rowOf(ty)) {
      return false;
    }
    const side = tx >= fx ? 1 : -1;
    return !(onRow.get(row) ?? []).some(
      (spot) => (spot - fx) * side > 1 && (tx - spot) * side > 1,
    );
  };

  // The channel under the rooms: a track of its own for every line that
  // runs along it, so none of them lies on another. Lines between rooms
  // on the top tracks, ways out down under them: a way down crosses
  // only the tracks under its own.
  let crossing = 0;
  let leaving = 0;
  let toBand = 0;
  // Which side a device's way to another room leaves it by: a hop into
  // that device comes in by the other.
  const exitSide = new Map<string, number>();
  for (const line of floor.lines) {
    const from = line.from.kind === "device" ? at.get(line.from.id) : undefined;
    const to = line.to.kind === "device" ? at.get(line.to.id) : undefined;
    if (from && to) {
      const fromRoom = roomAt.get(`${from.x}:${from.y}`);
      const toRoom = roomAt.get(`${to.x}:${to.y}`);
      if (fromRoom !== toRoom) {
        exitSide.set(`${from.x}:${from.y}`, to.x >= from.x ? 1 : -1);
      }
      if (fromRoom !== toRoom && !clearOnRow([from.x, from.y], [to.x, to.y])) {
        crossing += 1;
      }
    } else if (from || to) {
      const there = from ? line.to : line.from;
      if (
        (there.kind === "below" && floor.below) ||
        (there.kind === "loose" && floor.loose) ||
        there.kind === "node"
      ) {
        leaving += 1;
      }
      if ((there.kind === "loose" && floor.loose) || there.kind === "node") {
        toBand += 1;
      }
    }
  }
  let crossTrack = 0;
  let outTrack = crossing;
  const trackPad = floor.own && crossing > 0 ? COUNT_PAD : TRACK_PAD;
  const trackY = (track: number) => roomsBottom + trackPad + track * TRACK;
  const belowTop =
    roomsBottom +
    Math.max(
      GAP,
      trackPad + TRACK_PAD + Math.max(0, crossing + leaving - 1) * TRACK,
    );

  // A way to the band under the floors below goes round the end of their
  // strip, in a gutter right of it: through the strip it would run through
  // its words. Down that gutter, and back along under the strip.
  const gutter =
    floor.below && toBand > 0 ? 2 * TRACK_PAD + (toBand - 1) * TRACK : 0;

  // Under the rooms: the floors below, then what has no floor, then each
  // node without a device.
  const bandTop =
    belowTop + (floor.below ? belowHeight + Math.max(GAP, gutter) : 0);
  let bandX = 0;
  let loose: Box | undefined;
  if (floor.loose) {
    loose = { x: bandX, y: bandTop, width: BAND_WIDTH, height: bandHeight };
    bandX += BAND_WIDTH + GAP;
  }
  const nodes: PlacedNode[] = floor.nodes.map((node) => {
    const box = {
      x: bandX,
      y: bandTop,
      width: BAND_WIDTH,
      height: bandHeight,
    };
    bandX += BAND_WIDTH + GAP;
    return {
      node,
      ...box,
      at: [box.x + 36, box.y + bandHeight / 2] as Point,
    };
  });
  const hasBand = loose !== undefined || nodes.length > 0;

  const stripWidth = Math.max(roomsWidth, bandX - GAP);
  const width = stripWidth + gutter;
  const height = hasBand
    ? bandTop + bandHeight
    : floor.below
      ? belowTop + belowHeight
      : // The channel under the rooms, when a line runs along it.
        crossing + leaving > 0
        ? belowTop
        : roomsBottom;

  /**
   * Between two rooms: down the gap beside the one, along under all the
   * rooms, and up the gap beside the other. Never through a third room.
   */
  const under = (from: Point, to: Point): Point[] => {
    const offset = nextOffset();
    const [fx, fy] = from;
    const [tx, ty] = to;
    const side = tx >= fx ? 1 : -1;
    const gapX = fx + side * (SLOT_WIDTH / 2) + offset;
    const backX = tx - side * (SLOT_WIDTH / 2) + offset;
    const y = trackY(crossTrack++);
    return [
      [fx + side * HALF_ICON, fy],
      [gapX, fy],
      [gapX, y],
      [backX, y],
      [backX, ty],
      [tx - side * HALF_ICON, ty],
    ];
  };

  /** A way between two spots, through the gaps. */
  const between = (from: Point, to: Point): Point[] => {
    const offset = nextOffset();
    const [fx, fy] = from;
    const [tx, ty] = to;
    const [fromRow, toRow] = [rowOf(fy), rowOf(ty)];
    const side = tx >= fx ? 1 : -1;

    const fromRoom = roomAt.get(`${fx}:${fy}`);
    const toRoom = roomAt.get(`${tx}:${ty}`);

    // On one row, straight when nothing stands between them.
    if (clearOnRow(from, to)) {
      return [
        [fx + side * HALF_ICON, fy],
        [tx - side * HALF_ICON, ty],
      ];
    }
    if (fromRoom !== toRoom) {
      return under(from, to);
    }
    if (fromRow === toRow) {
      // Otherwise over them, in the gap above the row.
      const gapX = fx + side * (SLOT_WIDTH / 2) + offset;
      const backX = tx - side * (SLOT_WIDTH / 2) + offset;
      const y = gapOver(fromRow) + offset;
      return [
        [fx + side * HALF_ICON, fy],
        [gapX, fy],
        [gapX, y],
        [backX, y],
        [backX, ty],
        [tx - side * HALF_ICON, ty],
      ];
    }

    // To another row: along the gap beside the one, across in the gap
    // between the rows, and up or down the gap beside the other. Right
    // above or under it: by the side towards the middle of the room, so
    // the line ends on the device it goes through, apart from a line
    // that leaves the room by its side.
    const sameColumn = Math.abs(tx - fx) < 1;
    const lastColumn =
      fromRoom !== undefined &&
      fx + SLOT_WIDTH / 2 > fromRoom.x + fromRoom.width - ROOM_INSET - 1;
    const exit = exitSide.get(`${tx}:${ty}`);
    const upright = !sameColumn
      ? side
      : exit !== undefined
        ? -exit
        : lastColumn
          ? -1
          : side;
    const gapX = fx + upright * (SLOT_WIDTH / 2) + offset;
    const backX = sameColumn ? gapX : tx - side * (SLOT_WIDTH / 2) + offset;
    const into = backX > tx ? 1 : -1;
    const y = gapOver(Math.max(fromRow, toRow)) + offset;
    return [
      [fx + upright * HALF_ICON, fy],
      [gapX, fy],
      [gapX, y],
      [backX, y],
      [backX, ty],
      [tx + into * HALF_ICON, ty],
    ];
  };

  /** A way from a device out of its room, up or down, to a spot there. */
  const outOf = (id: string, up: boolean, to: Point): Point[] => {
    const placed = at.get(id)!;
    const room = roomBox.get(id)!;
    const offset = nextOffset();
    const side = to[0] >= placed.x ? 1 : -1;
    const gapX = placed.x + side * (SLOT_WIDTH / 2) + offset;
    if (up) {
      // Under the room's name, across to its door, and out.
      const headY = room.y + headOf.get(room)! + GAP_OVER + offset;
      const door = doorOf(room, gapX);
      return [
        [placed.x + side * HALF_ICON, placed.y],
        [gapX, placed.y],
        [gapX, headY],
        [door, headY],
        [door, to[1]],
      ];
    }
    const outY = trackY(outTrack++);
    return [
      [placed.x + side * HALF_ICON, placed.y],
      [gapX, placed.y],
      [gapX, outY],
      [to[0], outY],
      [to[0], to[1]],
    ];
  };

  let aroundTrack = 0;
  /** A way down to the band: round the end of the strip below, if any. */
  const toBandOf = (id: string, to: Point): Point[] => {
    if (!floor.below) {
      return outOf(id, false, to);
    }
    const lane = aroundTrack++;
    const x = stripWidth + TRACK_PAD + lane * TRACK;
    const y = belowTop + belowHeight + TRACK_PAD + lane * TRACK;
    return [...outOf(id, false, [x, y]), [to[0], y], to];
  };

  /** How many lines between two devices are drawn already. */
  const pairsDrawn = new Map<string, number>();
  const pathOf = (line: FloorLine): Point[] | undefined => {
    const fromId = line.from.kind === "device" ? line.from.id : undefined;
    const toId = line.to.kind === "device" ? line.to.id : undefined;
    const from = fromId ? at.get(fromId) : undefined;
    const to = toId ? at.get(toId) : undefined;
    if (from && to) {
      const path = between([from.x, from.y], [to.x, to.y]);
      // Two networks, or two routes the other way, between the same two
      // devices: each next one a little aside, so neither hides the other.
      const pair = [fromId, toId].sort().join(" ");
      const before = pairsDrawn.get(pair) ?? 0;
      pairsDrawn.set(pair, before + 1);
      if (before === 0) {
        return path;
      }
      // Aside in between, at the device on both ends.
      const aside = before * PAIR_ASIDE;
      return [
        path[0]!,
        ...path.map(([x, y]) => [x + aside, y + aside] as Point),
        path[path.length - 1]!,
      ];
    }
    const here = from ?? to;
    const hereId = fromId ?? toId;
    if (!here || !hereId) {
      return undefined;
    }
    const there = from ? line.to : line.from;
    let out: Point[] | undefined;
    if (there.kind === "above" && floor.above) {
      out = outOf(hereId, true, [here.x, aboveHeight]);
    } else if (there.kind === "below" && floor.below) {
      out = outOf(hereId, false, [here.x, belowTop]);
    } else if (there.kind === "loose" && loose) {
      const spot = Math.min(
        Math.max(here.x, loose.x + 36),
        loose.x + loose.width - 36,
      );
      out = toBandOf(hereId, [spot, bandTop]);
    } else if (there.kind === "node") {
      const node = nodes.find((placed) => placed.node.key === there.key);
      out = node ? toBandOf(hereId, [node.at[0], node.y]) : undefined;
    }
    // From the far end towards Home Assistant: turned around when the
    // device here is the nearer end.
    return out && (from ? out : [...out].reverse());
  };

  // Counts, in a gap and clear of each other: on the longest run across,
  // or where a run up or down crosses the gap between two rows.
  const pills: Point[] = [];
  /** The tops and bottoms of the strips, for a count to stay off. */
  const stripRows = [
    ...(floor.above ? [[0, aboveHeight]] : []),
    ...(floor.below ? [[belowTop, belowTop + belowHeight]] : []),
  ];
  /** Whether a count there would cover a name, an icon, a strip or another count. */
  const free = ([x, y]: Point) =>
    !pills.some(([px, py]) => Math.abs(px - x) < 46 && Math.abs(py - y) < 24) &&
    !stripRows.some(([from, to]) => y + 12 > from! && y - 12 < to!) &&
    !rooms.some(
      (room) =>
        x > room.x - 22 &&
        x < room.x + room.width + 22 &&
        y > room.y - 10 &&
        y < room.y + headOf.get(room)! - 4,
    ) &&
    !devices.some(
      (placed) =>
        Math.abs(placed.x - x) < NAME_WIDTH / 2 + 20 &&
        y > placed.y - HALF_ICON - 10 &&
        y < placed.y + HALF_ICON + 44,
    );
  /** Whether a spot is inside a room. */
  const inRoom = ([x, y]: Point) =>
    rooms.some(
      (room) =>
        x > room.x &&
        x < room.x + room.width &&
        y > room.y &&
        y < room.y + room.height,
    );
  const gapYs = Array.from({ length: 41 }, (_, index) => gapOver(index - 20));
  /** Spots along a line, a few pixels apart, from its middle out. */
  const alongOf = (points: Point[]): Point[] => {
    const spots: Point[] = [];
    points.slice(1).forEach(([toX, toY], index) => {
      const [fromX, fromY] = points[index]!;
      const length = Math.hypot(toX - fromX, toY - fromY);
      for (let step = 0; step <= length; step += 4) {
        const part = length === 0 ? 0 : step / length;
        spots.push([
          fromX + (toX - fromX) * part,
          fromY + (toY - fromY) * part,
        ]);
      }
    });
    const middle = spots.length / 2;
    return spots
      .map((spot, index) => ({ spot, away: Math.abs(index - middle) }))
      .sort((one, other) => one.away - other.away)
      .map(({ spot }) => spot);
  };
  /**
   * On a room's picture, a line to another room: its count on its own way
   * up into the device there, between the cards and the channel, where no
   * other line runs. Not on the channel, where every line to elsewhere
   * runs side by side.
   */
  const farSpot = (line: FloorLine, points: Point[]): Point | undefined => {
    const own = floor.own;
    if (own === undefined || crossing === 0) {
      return undefined;
    }
    const far = [line.from, line.to].find(
      (end) => end.kind === "device" && !own.has(end.id),
    );
    const near = [line.from, line.to].find(
      (end) => end.kind === "device" && own.has(end.id),
    );
    const there = far?.kind === "device" ? at.get(far.id) : undefined;
    if (!there || !near) {
      return undefined;
    }
    const y = roomsBottom + COUNT_PAD / 2;
    const upright = points
      .slice(1)
      .map((point, index) => [points[index]!, point] as const)
      .filter(
        ([one, other]) =>
          one[0] === other[0] &&
          Math.min(one[1], other[1]) < y &&
          Math.max(one[1], other[1]) > y,
      )
      .sort(
        ([one], [other]) =>
          Math.abs(one[0] - there.x) - Math.abs(other[0] - there.x),
      )[0];
    return upright ? [upright[0][0], y] : undefined;
  };

  const countAt = (points: Point[], first?: Point): Point => {
    const spots: Point[] = first ? [first] : [];
    const runs = points
      .slice(1)
      .map((point, index) => [points[index]!, point] as const);
    const across = runs
      .filter(
        ([one, other]) =>
          one[1] === other[1] && Math.abs(other[0] - one[0]) >= 56,
      )
      .sort(([a, b], [c, d]) => Math.abs(d[0] - c[0]) - Math.abs(b[0] - a[0]));
    for (const [one, other] of across) {
      spots.push([(one[0] + other[0]) / 2, one[1]]);
    }
    for (const [one, other] of runs) {
      if (one[0] !== other[0]) {
        continue;
      }
      const low = Math.min(one[1], other[1]);
      const high = Math.max(one[1], other[1]);
      for (const y of gapYs) {
        if (y > low + 12 && y < high - 12) {
          spots.push([one[0], y]);
        }
      }
      // Between the rooms and a strip or a band.
      const halfway: Point = [one[0], (low + high) / 2];
      if (high - low > 30 && !inRoom(halfway)) {
        spots.push(halfway);
      }
    }
    // None of those clear: anywhere along the line that is.
    const spot =
      spots.find(free) ?? alongOf(points).find(free) ?? spots[0] ?? points[0]!;
    pills.push(spot);
    return spot;
  };

  const lines: PlacedLine[] = [];
  for (const line of floor.lines) {
    const points = pathOf(line);
    if (!points) {
      continue;
    }
    const counted = showsCount(line);
    lines.push({
      line,
      d: roundedPath(points),
      end: endOf(points),
      counted,
      middle: counted ? countAt(points, farSpot(line, points)) : points[0]!,
    });
  }

  // Only across its own room: a line over the whole floor says nothing
  // a ring on the lane does not.
  const homeLines: string[] = [];
  if (home) {
    const inRoom = new Set(homeRoom?.devices.map((device) => device.id));
    for (const id of floor.homeEnds) {
      const end = at.get(id);
      if (end && inRoom.has(id)) {
        home.to.push(id);
        homeLines.push(roundedPath(between([end.x, end.y], [home.x, home.y])));
      }
    }
  }

  return {
    width,
    height,
    rooms,
    devices,
    lines,
    trunks: [],
    home,
    homeLines,
    above: floor.above
      ? { x: 0, y: 0, width: stripWidth, height: aboveHeight }
      : undefined,
    below: floor.below
      ? { x: 0, y: belowTop, width: stripWidth, height: belowHeight }
      : undefined,
    loose,
    nodes,
  };
};

/** The least air between a card and the edge of the box. */
const EDGE = 5;

/**
 * The view at rest, moved left just enough for the first card in view to
 * show whole, when only the margin of the fit cut it: on a phone 390 wide,
 * a room of three columns is 380 and lost its count past the edge. A card
 * wider than the box, or a first card cut at the left, like the room of
 * Home Assistant on a floor opened on it, is left as it is.
 */
export const wholeAtRest = <View extends { x: number; scale: number }>(
  view: View,
  cards: readonly { x: number; width: number }[],
  width: number,
): View => {
  const spans = cards
    .map((card) => ({
      left: view.x + card.x * view.scale,
      right: view.x + (card.x + card.width) * view.scale,
    }))
    // A card cut at the left is the first in view too: the view stays.
    .filter((card) => card.right > 0)
    .sort((one, other) => one.left - other.left);
  const first = spans[0];
  if (first === undefined) {
    return view;
  }

  const over = first.right - (width - EDGE);
  if (over <= 0 || over > first.left - EDGE) {
    return view;
  }
  return { ...view, x: view.x - over };
};

/** What floats in the bottom right corner of the box, and how far in. */
export interface Corner {
  width: number;
  height: number;
  margin: number;
}

/**
 * Whether a card reaches the corner something floats in, at this view of
 * a box this big: then the zoom covers it, and has to dock.
 */
export const reachesCorner = (
  cards: readonly Box[],
  view: { x: number; y: number; scale: number },
  box: { width: number; height: number },
  corner: Corner,
): boolean => {
  const right = box.width - corner.margin;
  const left = right - corner.width;
  const bottom = box.height - corner.margin;
  const top = bottom - corner.height;

  return cards.some((card) => {
    const cardLeft = view.x + card.x * view.scale;
    const cardRight = view.x + (card.x + card.width) * view.scale;
    const cardTop = view.y + card.y * view.scale;
    const cardBottom = view.y + (card.y + card.height) * view.scale;
    return (
      cardLeft < right &&
      cardRight > left &&
      cardTop < bottom &&
      cardBottom > top
    );
  });
};

/**
 * Whether the zoom docks under the picture: when a card at rest reaches
 * the corner it floats in. Judged on the box as it is with the zoom
 * floating. The box and the frame under it share a height docking does
 * not change: a frame taller by a docked zoom, or by More that came up
 * while panned, takes it from the box. So a docked zoom, with nothing in
 * its corner anymore, is judged on the same box and stays docked.
 *
 * `frame.floating` is how tall the frame was with the zoom floating, at
 * rest. Until that is measured, or where the zoom never floats, it floats.
 */
export const zoomDocks = <View extends { x: number; y: number; scale: number }>(
  cards: readonly Box[],
  fit: (box: { width: number; height: number }) => View,
  box: { width: number; height: number },
  frame: { height: number; floating: number },
  corner: Corner,
): boolean => {
  if (frame.floating === 0 || box.width === 0) {
    return false;
  }

  const floating = {
    width: box.width,
    height: box.height + frame.height - frame.floating,
  };
  return reachesCorner(cards, fit(floating), floating, corner);
};

/**
 * The cards not whole in view, past either edge of a box this wide: what
 * a picture says it has more of at rest. Nearest the edge first, so the
 * first is the next to show.
 */
export const cardsPast = <Card extends { x: number; width: number }>(
  cards: readonly Card[],
  view: { x: number; scale: number },
  width: number,
): { left: Card[]; right: Card[] } => {
  if (width === 0) {
    return { left: [], right: [] };
  }

  const left = cards
    .filter((card) => view.x + card.x * view.scale < -0.5)
    .sort((one, other) => other.x - one.x);
  const right = cards
    .filter((card) => view.x + (card.x + card.width) * view.scale > width + 0.5)
    .sort((one, other) => one.x - other.x);
  return { left, right };
};
