/**
 * Where the Connections lens draws on the whole home: the same house as
 * Rooms, the same areas on the same storeys, with an icon per device in
 * place of a square, and the backbone of each network over it.
 *
 * In a tile, the devices go in runs, one per network: its mark, then its
 * devices, those that pass others on first. A run that does not fit on
 * the row starts the next one. The tile is as tall as its runs need, so the
 * house grows, and nothing in it changes place against the others.
 *
 * Plain functions of what they get, like the rest of X-ray.
 */
import {
  AIR_UNDER,
  COLUMN_WIDTH,
  GAP,
  NAME_LINE as TILE_NAME_LINE,
  countWidth,
  nameHeight,
  type Box,
  type DrawnArea,
  type DrawnDevice,
  type Layout,
  type Sizes,
} from "./xray";
import {
  PROTOCOLS,
  WAYS,
  type ConnectionNode,
  type Connections,
  type ConnectedDevice,
  type HomeLine,
  type Way,
} from "./xray-connections";
import {
  REACH,
  TUBE,
  widthOf as lineWidthOf,
  type DrawnLine,
  type DrawnTrunk,
} from "./xray-connections-drawing";

/** The side of a device's icon. */
export const ICON = 22;
/** An icon and the gap after it. */
const ICON_PITCH = 26;
/** What a line keeps from an icon it goes past: half the gap in a run. */
const ICON_CLEAR = (ICON_PITCH - ICON) / 2;
/** How far from its middle a line leaves an icon at most, see `exitOffsets`. */
const EXIT_REACH = (ICON - TUBE) / 2;
/** Before the first icon of a run: the mark of its network. */
const RUN_LEAD = 20;
/** Between two runs on a row. */
const RUN_GAP = 12;
/** From one row of runs to the next. */
const ROW_PITCH = 31;
/** Where the icons start in a tile, from its left. */
const INSET_X = 14;
/** What a tile takes off its width for icons. */
const INSET_WIDTH = 26;
/** The middle of the first row, from the top of a tile: under its name. */
const FIRST_ROW = 50;
/**
 * The middle of the first row of a tile: under the last line of its name.
 * A long name wraps the way Rooms wraps it, never cut with an ellipsis.
 */
const firstRowOf = (area: DrawnArea, width: number): number =>
  FIRST_ROW +
  nameHeight(area, width, countWidth(area.devices.length)) -
  TILE_NAME_LINE;
/** Under the last row, to the bottom of a tile. */
const BOTTOM = 22;
/** What No room yet says under its icons. */
const CORNER_FOOT = 18;
/** Under what No room yet says, to its edge: its padding, see `xray.css`. */
const CORNER_PAD = 12;

/**
 * The box of nodes without a device: wider than a column, and wider still
 * for a long name, up to a limit. A name is how someone knows their border
 * router: past the limit it wraps, it is never cut off.
 */
const NODES_WIDTH = 210;
const NODES_WIDEST = 320;
/** What a row keeps beside its name: the box's edges and the icon. */
const NODES_BESIDE = 60;
/**
 * About how wide a letter of a name is, in its 13px semibold. On the wide
 * side: a name taken for shorter than it is would wrap in a row too low
 * for it. A capital takes more than a small letter, and an M or a W the
 * most: a name in capitals must not slip under the estimate. Chinese,
 * Japanese and Korean take a full square each, the size of the font.
 */
const NAME_LETTER = 7.8;
const NAME_CAPITAL = 9.6;
const NAME_WIDE = 12.4;
const NAME_FULL = 13;
const FULL_WIDTH =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u;
const letterWidth = (letter: string): number => {
  if (FULL_WIDTH.test(letter)) {
    return NAME_FULL;
  }
  if (/[MWmw]/.test(letter)) {
    return NAME_WIDE;
  }
  return /[\p{Lu}\d]/u.test(letter) ? NAME_CAPITAL : NAME_LETTER;
};
const widthOf = (text: string): number =>
  [...text].reduce((sum, letter) => sum + letterWidth(letter), 0);
/**
 * How many lines a name takes in a box this wide: wrapped at its words,
 * the way the page wraps it, and a word too long for a line broken up.
 */
const linesOf = (name: string, width: number): number => {
  const fits = Math.max(NAME_WIDE, width - NODES_BESIDE);
  const space = letterWidth(" ");
  let lines = 1;
  let used = 0;
  for (const word of name.split(/\s+/).filter(Boolean)) {
    const wide = widthOf(word);
    const needed = used === 0 ? wide : used + space + wide;
    if (needed <= fits) {
      used = needed;
      continue;
    }
    if (used > 0) {
      lines += 1;
    }
    // A word longer than a line breaks: its last piece starts the line.
    lines += Math.ceil(wide / fits) - 1;
    used = wide % fits || fits;
  }
  return lines;
};

/** From the house to the box, and from the box to No room yet. */
const NODES_GAP = 28;
/** Its title, over its first row. */
const NODES_HEAD = 44;
/** One node: its icon and its name, and each line more its name wraps to. */
const NODES_ROW = 32;
const NAME_LINE = 16;
/**
 * Room for what it says under its rows. The words wrap as they need: this
 * only sizes the picture, nothing is placed under it.
 */
const NODES_FOOT = 72;

/** A device's icon, placed: its middle. */
export interface PlacedIcon {
  device: ConnectedDevice;
  x: number;
  y: number;
}

/** The mark of a network at the start of a run: its middle. */
export interface PlacedMark {
  key: string;
  way: Way;
  x: number;
  y: number;
}

/**
 * A line, drawn. A line to a hub in another room is two parts: its own,
 * from the device to the edge of its room, and the trunk it shares there
 * with every device of that room behind the same hub.
 */
export type PlacedLine = DrawnLine<HomeLine>;

/**
 * The part of the lines to one hub that leave one room together: from the
 * edge of the room to the hub. It says nothing of its own: what one device
 * on it says is that device's, on that device's own part.
 */
export interface PlacedTrunk extends DrawnTrunk {
  protocol: HomeLine["protocol"];
  /** The hub it goes to. */
  hub: string;
}

/** A node without a device, placed: the middle of its icon, and its row. */
export interface PlacedNode {
  node: ConnectionNode;
  x: number;
  y: number;
  /** How tall its row is, for a name that wraps. */
  height: number;
}

export interface ConnectionsPicture {
  /** The house, and the box of nodes beside it when there is one. */
  width: number;
  height: number;
  icons: PlacedIcon[];
  marks: PlacedMark[];
  lines: PlacedLine[];
  trunks: PlacedTrunk[];
  /** The nodes without a device a line ends at, in a box of their own. */
  nodes: { box: Box; icons: PlacedNode[] } | undefined;
  /** No room yet: beyond the box of nodes, when there is one. */
  corner: Box | undefined;
}

/** The runs of a tile: each network's devices together, in their order. */
export const runsOf = (
  devices: DrawnDevice[],
  connections: Connections,
): { way: Way; devices: ConnectedDevice[] }[] => {
  const runs: { way: Way; devices: ConnectedDevice[] }[] = [];
  for (const way of WAYS) {
    const inRun = devices
      .map((device) => connections.devices.get(device.id))
      .filter((device): device is ConnectedDevice => device?.way === way);
    if (inRun.length === 0) {
      continue;
    }
    // Who passes others on first: where the backbone comes in. The rest
    // stays in the order of the room, which is by name.
    inRun.sort((one, other) => Number(other.passesOn) - Number(one.passesOn));
    runs.push({ way, devices: inRun });
  }
  return runs;
};

/**
 * Where the runs of a tile go, from its top left, in a box this wide, the
 * first row this far down. A run that does not fit on what is left of a
 * row starts a new row, and one longer than a whole row goes on over the
 * next.
 */
const placeRuns = (
  devices: DrawnDevice[],
  connections: Connections,
  width: number,
  firstRow = FIRST_ROW,
): { icons: PlacedIcon[]; marks: PlacedMark[]; rows: number } => {
  const icons: PlacedIcon[] = [];
  const marks: PlacedMark[] = [];
  const room = width - INSET_WIDTH;
  const perRow = Math.max(
    1,
    Math.floor((room - RUN_LEAD + ICON_PITCH - ICON) / ICON_PITCH),
  );

  let x = INSET_X;
  let row = 0;
  for (const run of runsOf(devices, connections)) {
    for (let start = 0; start < run.devices.length; start += perRow) {
      const part = run.devices.slice(start, start + perRow);
      const length = RUN_LEAD + part.length * ICON_PITCH - (ICON_PITCH - ICON);
      if (x > INSET_X && x + length > INSET_X + room) {
        x = INSET_X;
        row += 1;
      }
      const y = firstRow + row * ROW_PITCH;
      marks.push({ key: `${run.way}:${start}`, way: run.way, x: x + 6, y });
      part.forEach((device, index) => {
        icons.push({
          device,
          x: x + RUN_LEAD + ICON / 2 + index * ICON_PITCH,
          y,
        });
      });
      x += length + RUN_GAP;
    }
  }
  return { icons, marks, rows: icons.length === 0 ? 1 : row + 1 };
};

/** How tall a tile is with its runs, under a first row this far down. */
const heightFor = (rows: number, firstRow = FIRST_ROW): number =>
  firstRow + (rows - 1) * ROW_PITCH + ICON / 2 + BOTTOM;

/**
 * The sizes the house is laid out with, for these connections: its tiles,
 * and the corner of the devices in no room yet, a column beside it.
 */
export const connectionSizes = (
  connections: Connections,
  noRoom: DrawnDevice[],
): Sizes => ({
  tile: (area: DrawnArea, width: number) =>
    heightFor(
      placeRuns(area.devices, connections, width).rows,
      firstRowOf(area, width),
    ),
  // The corner says how to give them a room under its icons.
  corner: () =>
    heightFor(placeRuns(noRoom, connections, COLUMN_WIDTH).rows) + CORNER_FOOT,
  rowGap: rowGapFor(connections.lines),
  gutter: gutterFor(connections.lines),
  besideGap: besideGapFor(connections.lines),
});

/** Between two lanes in a gap, at least: two lines of many networks. */
const LANE_STEP = 2.6;
/** Between the lines of two lanes side by side, at least. */
const LANE_CLEAR = 0.36;
/** What a gap keeps clear of the rooms on both sides of it. */
const GAP_CLEAR = 3;

/** As wide as the lines of a lane are drawn at most: a tube, or a strong line. */
const laneWidth = (lane: string): number =>
  lane.startsWith("hub:") ? TUBE : lineWidthOf("strong");

/**
 * Lanes spread out as far as `LANE` apart, closer when there are many: as
 * far apart as each other, whatever is drawn in them.
 */
const evenLane = (lanes: number): number =>
  lanes > 1
    ? Math.min(
        LANE,
        Math.max(LANES_SPREAD, (lanes - 1) * LANE_STEP) / (lanes - 1),
      )
    : 0;

/**
 * Where each lane goes, from the middle of them all: `evenLane` apart, but
 * never closer than both neighbours are drawn wide. A tube is wider than a
 * line, and two side by side would lie on each other.
 */
export const laneOffsets = (lanes: readonly string[]): Map<string, number> => {
  const even = evenLane(lanes.length);
  const at = [0];
  for (let index = 1; index < lanes.length; index++) {
    const apart =
      (laneWidth(lanes[index - 1]!) + laneWidth(lanes[index]!)) / 2 +
      LANE_CLEAR;
    at.push(at[index - 1]! + Math.max(even, apart));
  }
  const middle = at[at.length - 1]! / 2;
  return new Map(lanes.map((lane, index) => [lane, at[index]! - middle]));
};

/**
 * Where each lane leaves an icon, from its middle: `evenLane` apart, but
 * never wider than the icon. A tube at the outer lane still starts on its
 * own icon, not beside it or on the one next to it.
 */
export const exitOffsets = (lanes: readonly string[]): Map<string, number> => {
  const step =
    lanes.length > 1
      ? Math.min(evenLane(lanes.length), (ICON - TUBE) / (lanes.length - 1))
      : 0;

  return new Map(
    lanes.map((lane, index) => [lane, (index - (lanes.length - 1) / 2) * step]),
  );
};

/** How far apart the outermost lanes are. */
const lanesWidth = (lanes: readonly string[]): number => {
  const offsets = [...laneOffsets(lanes).values()];
  return offsets.length > 0 ? Math.max(...offsets) - Math.min(...offsets) : 0;
};

/**
 * The gap under a row of rooms: as wide as the house's, unless the lanes
 * of these lines need more. Every network a lane, and its lines to a hub
 * one more beside it.
 */
export const rowGapFor = (lines: readonly HomeLine[]): number =>
  Math.max(GAP, lanesWidth(lanesOf(lines)) + 2 * GAP_CLEAR);

/** How far apart the outer lanes of these lines are, at most. */
const spreadOf = (lanes: readonly string[]): number =>
  Math.max(LANES_SPREAD, lanesWidth(lanes));

/** Between the widest a line is drawn and a word, at least. */
const WORD_CLEAR = 2;

/**
 * Along a wall, beside the rooms: every lane, and on both sides of them
 * room for the widest a line is drawn, picked on its halo. The words over
 * the rooms on one side, a floor's name beside the house on the other:
 * neither is touched, see `layoutLook`.
 */
export const gutterFor = (lines: readonly HomeLine[]): number =>
  spreadOf(lanesOf(lines)) + 2 * (REACH + WORD_CLEAR);

/**
 * Between the house and the column of Outside beside it: a gutter for the
 * lanes down the house's wall, and one for the lanes up to the column. A
 * line between the two runs along the ground from one to the other, and
 * neither lies on the other.
 */
export const besideGapFor = (lines: readonly HomeLine[]): number =>
  2 * gutterFor(lines);

/**
 * Control points of a line from a to b. Side by side: a soft bow. One
 * above the other: leave and arrive upright. The rule of the mockups.
 */
const swoop = (
  [x1, y1]: [number, number],
  [x2, y2]: [number, number],
): [[number, number], [number, number]] => {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (Math.abs(dx) > 2.4 * Math.abs(dy)) {
    const bow = Math.abs(dy) < 16 ? -Math.min(22, Math.abs(dx) * 0.1) : 0;
    return [
      [x1 + dx * 0.45, y1 + bow],
      [x2 - dx * 0.45, y2 + bow],
    ];
  }
  return [
    [x1, y1 + dy * 0.55],
    [x2, y2 - dy * 0.55],
  ];
};

const round = (value: number): string => value.toFixed(1);

/** The path of a line from a to b. */
export const curve = (a: [number, number], b: [number, number]): string => {
  const [c1, c2] = swoop(a, b);
  return (
    `M${round(a[0])} ${round(a[1])}` +
    `C${round(c1[0])} ${round(c1[1])} ${round(c2[0])} ${round(c2[1])} ` +
    `${round(b[0])} ${round(b[1])}`
  );
};

/** From the middle of an icon to just off it, along a line. */
const OFF_ICON = 17;

type Point = [number, number];

/** Just off the icon at `a`, heading for `toward`. */
const endAt = (a: Point, toward: Point): PlacedLine["end"] => {
  const dx = toward[0] - a[0];
  const dy = toward[1] - a[1];
  const length = Math.hypot(dx, dy) || 1;
  return {
    x: a[0] + (dx / length) * OFF_ICON,
    y: a[1] + (dy / length) * OFF_ICON,
    angle: (Math.atan2(dy, dx) * 180) / Math.PI,
  };
};

/** How many straight stretches a direct line is followed by. */
const CURVE_STEPS = 64;

/**
 * A line straight from a to b, and its device end: on the curve as drawn,
 * which bends away from where it starts out heading.
 */
const direct = (a: Point, b: Point) => {
  const [c1, c2] = swoop(a, b);
  const drawn: Point[] = [];
  for (let step = 0; step <= CURVE_STEPS; step++) {
    const t = step / CURVE_STEPS;
    const u = 1 - t;
    drawn.push([
      u * u * u * a[0] +
        3 * u * u * t * c1[0] +
        3 * u * t * t * c2[0] +
        t * t * t * b[0],
      u * u * u * a[1] +
        3 * u * u * t * c1[1] +
        3 * u * t * t * c2[1] +
        t * t * t * b[1],
    ]);
  }
  return { d: curve(a, b), end: endAlong(drawn) };
};

/**
 * The device end of a path through points: where the drawn path, its
 * corners rounded as `around` rounds them, first gets as far from the
 * icon as `OFF_ICON`, heading the way the path heads there. A first turn
 * nearer than that, like a step aside to a lane or out of a detour, is
 * followed, never cut: the mark sits on the line, the arrow along it.
 */
const endOf = (points: readonly Point[]): PlacedLine["end"] =>
  endAlong(flattened(points));

/**
 * Where a path drawn as these straight stretches first gets `OFF_ICON`
 * from its start, heading the way it heads there.
 */
const endAlong = (drawn: readonly Point[]): PlacedLine["end"] => {
  const start = drawn[0]!;
  for (let index = 1; index < drawn.length; index++) {
    const from = drawn[index - 1]!;
    const to = drawn[index]!;
    const along = offIconOn(start, from, to);
    if (along === undefined) {
      continue;
    }

    const dx = to[0] - from[0];
    const dy = to[1] - from[1];
    return {
      x: from[0] + dx * along,
      y: from[1] + dy * along,
      angle: (Math.atan2(dy, dx) * 180) / Math.PI,
    };
  }
  return endAt(start, drawn[drawn.length - 1]!);
};

/**
 * Where on the stretch from `from` to `to`, as a part of it, a point first
 * is `OFF_ICON` from `start`. Undefined when it stays nearer, or the
 * stretch starts farther already.
 */
const offIconOn = (
  start: Point,
  from: Point,
  to: Point,
): number | undefined => {
  const fx = from[0] - start[0];
  const fy = from[1] - start[1];
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const near = fx * fx + fy * fy - OFF_ICON * OFF_ICON;
  if (near > 0) {
    return undefined;
  }

  // Where |from + t * (to - from) - start| is OFF_ICON: the larger root,
  // since the stretch starts inside.
  const a = dx * dx + dy * dy;
  if (a === 0) {
    return undefined;
  }
  const b = 2 * (fx * dx + fy * dy);
  const t = (-b + Math.sqrt(b * b - 4 * a * near)) / (2 * a);
  return t <= 1 ? t : undefined;
};

/** How many straight stretches a rounded corner is followed by. */
const CORNER_STEPS = 8;

/** The path `around` draws through points, as straight stretches. */
const flattened = (points: readonly Point[]): Point[] => {
  const kept = keptOf(points);
  const drawn: Point[] = [kept[0]!];
  for (const turn of turnsOf(kept)) {
    drawn.push(turn.in);
    for (let step = 1; step <= CORNER_STEPS; step++) {
      const t = step / CORNER_STEPS;
      const u = 1 - t;
      drawn.push([
        u * u * turn.in[0] + 2 * u * t * turn.at[0] + t * t * turn.out[0],
        u * u * turn.in[1] + 2 * u * t * turn.at[1] + t * t * turn.out[1],
      ]);
    }
  }
  drawn.push(kept[kept.length - 1]!);
  return drawn;
};

/** A box of text on the picture: what no line may run through. */
export interface Words {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Over the first row of icons in a tile: its name and its count. */
const TILE_HEAD = FIRST_ROW - ICON / 2 - 2;
/** The name of a floor over its rooms, on a narrow screen. */
const RAIL_HEAD = 40;
/** A line in a gap keeps off the edges: one network beside the other. */
const LANE = 3;
/**
 * How far apart the outer lanes may be at most: in the gap between two
 * rows, every lane keeps off the rooms on both sides.
 */
const LANES_SPREAD = 9;
/** How round a line turns a corner on its way around. */
const TURN = 6;

const inside = (x: number, y: number, words: Words): boolean =>
  x > words.x &&
  x < words.x + words.width &&
  y > words.y &&
  y < words.y + words.height;

/** Whether the line from a to b runs through these words: by its points. */
const through = (
  a: [number, number],
  b: [number, number],
  words: readonly Words[],
): boolean => {
  const [c1, c2] = swoop(a, b);
  const steps = Math.max(
    24,
    Math.ceil((Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1])) / 4),
  );
  for (let step = 1; step < steps; step++) {
    const t = step / steps;
    const u = 1 - t;
    const x =
      u * u * u * a[0] +
      3 * u * u * t * c1[0] +
      3 * u * t * t * c2[0] +
      t * t * t * b[0];
    const y =
      u * u * u * a[1] +
      3 * u * u * t * c1[1] +
      3 * u * t * t * c2[1] +
      t * t * t * b[1];
    if (words.some((each) => inside(x, y, each))) {
      return true;
    }
  }
  return false;
};

/** Points of a path, each one that repeats the one before it left out. */
const keptOf = (points: readonly Point[]): Point[] =>
  points.filter(
    (point, index) =>
      index === 0 ||
      point[0] !== points[index - 1]![0] ||
      point[1] !== points[index - 1]![1],
  );

/** Each corner of a path, rounded: in at `in`, around `at`, out at `out`. */
const turnsOf = (kept: readonly Point[]) => {
  const turns: { in: Point; at: Point; out: Point }[] = [];
  for (let index = 1; index < kept.length - 1; index++) {
    const [x, y] = kept[index]!;
    const [px, py] = kept[index - 1]!;
    const [nx, ny] = kept[index + 1]!;
    const into = Math.min(TURN, Math.hypot(x - px, y - py) / 2);
    const out = Math.min(TURN, Math.hypot(nx - x, ny - y) / 2);
    turns.push({
      in: [x - Math.sign(x - px) * into, y - Math.sign(y - py) * into],
      at: [x, y],
      out: [x + Math.sign(nx - x) * out, y + Math.sign(ny - y) * out],
    });
  }
  return turns;
};

/** A path through these points, its corners rounded. */
const around = (points: readonly [number, number][]): string => {
  const kept = keptOf(points);
  let d = `M${round(kept[0]![0])} ${round(kept[0]![1])}`;
  for (const turn of turnsOf(kept)) {
    d += `L${round(turn.in[0])} ${round(turn.in[1])}Q${round(turn.at[0])} ${round(turn.at[1])} ${round(turn.out[0])} ${round(turn.out[1])}`;
  }
  const last = kept[kept.length - 1]!;
  return `${d}L${round(last[0])} ${round(last[1])}`;
};

/**
 * Everything the lens draws on the house: icons, marks, the backbone.
 *
 * With `under`, the box of nodes without a device goes under everything
 * else, as wide as the house allows: for a house that reads down, like
 * Problems', where nothing stands beside it.
 */
export const placeConnections = (
  layout: Layout,
  connections: Connections,
  noRoom: DrawnDevice[],
  options: { under?: boolean } = {},
): ConnectionsPicture => {
  const icons: PlacedIcon[] = [];
  const marks: PlacedMark[] = [];
  const { nodes, corner } = options.under
    ? placeNodesUnder(
        layout,
        connections.nodes,
        // The lowest lane of the gap under the last row, picked, and clear
        // of a word: as `wallLane` keeps one beside a wall.
        rowGapFor(connections.lines) / 2 +
          spreadOf(lanesOf(connections.lines)) / 2 +
          REACH +
          WORD_CLEAR,
      )
    : placeNodes(layout, connections.nodes);

  const boxes = layout.tiles.map((tile) => ({
    key: tile.area.id,
    x: tile.x,
    y: tile.y,
    width: tile.width,
    devices: tile.area.devices,
    firstRow: firstRowOf(tile.area, tile.width),
  }));
  if (corner) {
    // Its name is the same few words in every home: it keeps its one line.
    boxes.push({ key: "", ...corner, devices: noRoom, firstRow: FIRST_ROW });
  }

  // The room of each device, or No room yet: a line to a hub elsewhere
  // leaves it in a trunk.
  const roomOf = new Map<string, string>();
  for (const box of boxes) {
    const placed = placeRuns(box.devices, connections, box.width, box.firstRow);
    for (const icon of placed.icons) {
      icons.push({ ...icon, x: box.x + icon.x, y: box.y + icon.y });
      roomOf.set(icon.device.id, box.key || ":no_room");
    }
    for (const mark of placed.marks) {
      marks.push({
        ...mark,
        key: `${box.key}:${mark.key}`,
        x: box.x + mark.x,
        y: box.y + mark.y,
      });
    }
  }

  const at = new Map(
    icons.map((icon) => [icon.device.id, [icon.x, icon.y] as Point]),
  );
  const nodeAt = new Map(
    (nodes?.icons ?? []).map((icon) => [
      icon.node.key,
      [icon.x, icon.y] as Point,
    ]),
  );
  // What a line of its own may not run through: every icon but its ends'.
  const iconBoxes = icons.map((icon) => ({
    id: icon.device.id,
    box: {
      x: icon.x - ICON / 2,
      y: icon.y - ICON / 2,
      width: ICON,
      height: ICON,
    },
  }));
  const othersOf = (line: HomeLine): Words[] =>
    iconBoxes
      .filter(({ id }) => id !== line.from && id !== line.to)
      .map(({ box }) => box);

  const lines: PlacedLine[] = [];
  const trunks = new Map<string, PlacedTrunk>();
  const route = options.under
    ? routing(
        layout,
        boxes,
        corner,
        nodes,
        lanesOf(connections.lines),
        rowGapFor(connections.lines),
        [...at.values()],
      )
    : undefined;
  for (const line of connections.lines) {
    const from = at.get(line.from);
    const toNode = line.to === undefined;
    const to = toNode ? nodeAt.get(line.node ?? "") : at.get(line.to!);
    if (!from || !to) {
      continue;
    }

    // A line to a hub in another room joins the trunk of its room to that
    // hub at the edge of the room: one trunk per room and hub, not a line
    // per device all the way.
    const room = roomOf.get(line.from);
    if (route && line.throughHub && !toNode && room !== roomOf.get(line.to!)) {
      const lane = laneKey(line);
      const key = `${room}>${line.to}>${line.protocol}`;
      const port = route.port(from, to, lane);
      const own = route.toPort(from, port, lane);
      lines.push({ line, d: own.d, end: own.end, trunk: key });
      const trunk = trunks.get(key);
      if (trunk) {
        trunk.lines.push(line.key);
      } else {
        trunks.set(key, {
          key,
          protocol: line.protocol,
          hub: line.to!,
          lines: [line.key],
          d: route.trunk(port, to, lane, from),
        });
      }
      continue;
    }

    const placed = route
      ? route.line(from, to, toNode, laneKey(line), othersOf(line))
      : direct(from, to);
    lines.push({ line, ...placed });
  }

  return {
    width: Math.max(
      layout.width,
      nodes ? nodes.box.x + nodes.box.width + 20 : 0,
      corner ? corner.x + corner.width + 20 : 0,
    ),
    height: nodes
      ? Math.max(layout.height, nodes.box.y + nodes.box.height + 40)
      : layout.height,
    icons,
    marks,
    lines,
    trunks: [...trunks.values()],
    nodes,
    corner,
  };
};

/**
 * The lane a line keeps in a gap and along a wall: its network's. A line to
 * a hub keeps a lane of its own, beside its network's: its look is its own.
 */
const laneKey = (line: HomeLine): string =>
  line.throughHub ? `hub:${line.protocol}` : line.protocol;

/** The lanes of these lines, in the order of the networks. */
const lanesOf = (lines: readonly HomeLine[]): string[] => {
  const used = new Set(lines.map(laneKey));
  return [...PROTOCOLS, "hub"]
    .flatMap((protocol) => [protocol, `hub:${protocol}`])
    .filter((lane) => used.has(lane));
};

/**
 * How a line goes in a house that reads down, where rooms sit in rows that
 * wrap: never through the words on a card, a floor's name or what stands
 * outside. A line that would goes around: out of its room into the gap
 * under its row, along it to the wall nearest both ends, along the wall to
 * the gap under the other room's row, and up into the other room. Always
 * the gap under a row: a room's name is at its top. To the box of nodes,
 * along the left wall to the node's row, and in from its left: its names
 * are right of its icons.
 *
 * In a gap and along a wall each network drawn keeps a lane of its own, so
 * two lines on the same stretch do not lie on each other.
 *
 * With Outside in a column beside the house, the house keeps its own walls:
 * a line of the house never goes around the column. A line between the
 * house and the column runs along the ground: down the house's wall to the
 * gap under the lowest rows, along it, and up the gap beside the column.
 * Within the column, a line goes around by that gap, as by a wall.
 */
const routing = (
  layout: Layout,
  boxes: readonly { x: number; y: number; width: number; height?: number }[],
  corner: Box | undefined,
  nodes: ConnectionsPicture["nodes"],
  ways: readonly string[],
  rowGap: number,
  icons: readonly Point[] = [],
) => {
  const words = lineWords(layout, corner, nodes);

  // Each lane its own, see `laneOffsets`. A gap made wider for them has
  // room for every lane.
  const spread = spreadOf(ways);
  const offsets = laneOffsets(ways);
  // Along a wall the lanes spread as wide, in the gutter `layoutLook`
  // keeps: the innermost one, picked, still clear of the words over the
  // rooms.
  const wallLane = REACH + WORD_CLEAR + spread / 2;
  const laneOf = (lane: string) => offsets.get(lane) ?? 0;
  // Out of an icon, closer than in a gap: further out, a line would leave
  // beside its icon, or on the way out of the icon next to it.
  const exits = exitOffsets(ways);
  const exitOf = (lane: string) => exits.get(lane) ?? 0;

  // Outside everything, the words too: a floor's name may reach further
  // than its rooms.
  const all = [
    ...boxes.map((box) => ({
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height ?? 0,
    })),
    ...(nodes ? [nodes.box] : []),
    ...words,
  ];
  // Outside in a column beside the house: everything in it starts right of
  // the house, at its head.
  const column = layout.outside?.beside ? layout.outside.head : undefined;
  const inColumn = (box: Box) => column !== undefined && box.x >= column.x;
  const outside = (point: Point) =>
    column !== undefined && point[0] >= column.x;
  // With the column beside it, the box of nodes under a narrow house may
  // reach past the house, a long name more so: its walls are the rooms'.
  // A line to a node runs down the left wall, which the box starts at.
  const underHouse = (box: Box) =>
    column !== undefined && nodes !== undefined && box.y >= nodes.box.y;
  const house = all.filter((box) => !inColumn(box) && !underHouse(box));
  const left = Math.min(...house.map((box) => box.x));
  const right = Math.max(...house.map((box) => box.x + box.width));
  const sized: Box[] = layout.tiles.map((tile) => ({
    x: tile.x,
    y: tile.y,
    width: tile.width,
    height: tile.height,
  }));
  // The areas drawn apart, beside the house or under it.
  const apartIds = new Set(
    layout.outside?.parts.flatMap((part) => part.areas) ?? [],
  );
  const apart = sized.filter((_, index) =>
    apartIds.has(layout.tiles[index]!.area.id),
  );
  if (corner) {
    sized.push(corner);
  }

  const within = ([x, y]: [number, number], box: Box) =>
    x >= box.x &&
    x <= box.x + box.width &&
    y >= box.y &&
    y <= box.y + box.height;

  /** The middle of the gap under the row this point is in. */
  const gapUnder = (point: [number, number]): number => {
    const own = sized.find((box) => within(point, box));
    if (!own) {
      return point[1];
    }
    // As low as anything beside it in the row reaches, like No room yet:
    // in the house, or in the column beside it.
    const ownBottom = own.y + own.height;
    const bottom = Math.max(
      ...sized
        .filter((box) => inColumn(box) === inColumn(own))
        .filter((box) => box.y < ownBottom && box.y + box.height > own.y)
        .map((box) => box.y + box.height),
    );
    return bottom + rowGap / 2;
  };

  /**
   * From an icon down to the gap under its row, in its network's lane: the
   * icon under it in the same column may be of another network, with a
   * line of its own down. Out of No room yet it goes sideways first, into
   * the gap left of it: what it says is at its foot.
   *
   * It starts under the icon, in its lane, not in the icon's middle: two
   * lines of one device would share the way out to their lanes, and in a
   * wide gap that is longer than the icon hides.
   */
  const leg = (
    point: [number, number],
    gap: number,
    lane: number,
    exit: number,
  ): [number, number][] => {
    // Under its own row, between it and the next: what a leg goes along
    // when another icon is in its way, each network a little apart. A
    // row's icons keep clear of it, and under the last row is the tile's
    // own margin.
    const beside = (exit * (ROW_PITCH - ICON)) / ICON;
    const under = point[1] + ROW_PITCH / 2 + beside;
    const others = icons.filter(([x, y]) => x !== point[0] || y !== point[1]);

    if (corner && within(point, corner)) {
      // Into the gap left of it, as wide as a row's: beside a room
      // `layoutLook` keeps it so, and left of everything the gutter is.
      const side = corner.x - rowGap / 2 + lane;
      // Past an icon on its row, it goes between its row and the next
      // instead: under it, or over it on the last row, where what No room
      // yet says is under it.
      const inTheWay = others.some(
        ([x, y]) =>
          Math.abs(y - point[1]) < ICON / 2 && x > side && x < point[0],
      );
      const rowAt = (y: number) =>
        others.some(
          (other) => within(other, corner) && Math.abs(other[1] - y) < 1,
        );
      const between = rowAt(point[1] + ROW_PITCH)
        ? under
        : rowAt(point[1] - ROW_PITCH)
          ? point[1] - ROW_PITCH / 2 + beside
          : undefined;
      if (!inTheWay) {
        return [point, [side, point[1]], [side, gap]];
      }
      if (between !== undefined) {
        return [point, [point[0], between], [side, between], [side, gap]];
      }
      // One row only, words over it and under it: out the other side, when
      // nothing is in the way there.
      const otherSide = corner.x + corner.width + rowGap / 2 - lane;
      const rightFree = !others.some(
        ([x, y]) =>
          Math.abs(y - point[1]) < ICON / 2 && x > point[0] && x < otherSide,
      );
      if (rightFree) {
        return [point, [otherSide, point[1]], [otherSide, gap]];
      }
      // Icons on both sides: under the row, just over what No room yet
      // says, as far from it as a picked line reaches.
      const channel = footTop(corner) - REACH;
      return [point, [point[0], channel], [side, channel], [side, gap]];
    }

    const down = point[0] + exit;
    // The icons a way down at `x` would run through, from under its row.
    const below = others.filter(
      ([, y]) => y - ICON / 2 < gap && y + ICON / 2 > under,
    );
    const clear = (x: number) =>
      below.every(([ix]) => Math.abs(ix - x) >= ICON / 2 + ICON_CLEAR);
    if (clear(down)) {
      return [
        [down, point[1]],
        [down, gap],
      ];
    }

    // Another icon below it: along under its row to the nearest way down
    // past every icon, in its own room: beside one, where the next leaves
    // room.
    const own = sized.find((box) => within(point, box));
    const aside = below
      // Each network a little apart, as out of its icon: as far beside it
      // as the outermost exit, and its own exit on top.
      .flatMap(([ix]) => [
        ix - ICON / 2 - ICON_CLEAR - EXIT_REACH + exit,
        ix + ICON / 2 + ICON_CLEAR + EXIT_REACH + exit,
      ])
      .filter(
        (x) =>
          clear(x) &&
          (own === undefined ||
            (x > own.x + ICON_CLEAR && x < own.x + own.width - ICON_CLEAR)),
      )
      .sort((one, other) => Math.abs(one - down) - Math.abs(other - down))[0];
    if (aside === undefined) {
      return [
        [down, point[1]],
        [down, gap],
      ];
    }
    return [
      [down, point[1]],
      [down, under],
      [aside, under],
      [aside, gap],
    ];
  };

  /** The wall nearest both ends, in this lane. */
  const wallFor = (from: Point, to: Point, toNode: boolean, lane: number) => {
    const wallLeft = left - wallLane + lane;
    const wallRight = right + wallLane - lane;
    return toNode ||
      Math.abs(from[0] - wallLeft) + Math.abs(to[0] - wallLeft) <=
        Math.abs(from[0] - wallRight) + Math.abs(to[0] - wallRight)
      ? wallLeft
      : wallRight;
  };

  /** From the gap under a row, along the wall if it must, into `to`. */
  const onward = (
    start: Point,
    to: Point,
    toNode: boolean,
    lane: number,
    exit: number,
    wall: number,
  ): Point[] => {
    if (toNode) {
      return [[wall, start[1]], [wall, to[1]], to];
    }
    const into = gapUnder(to) + lane;
    const back = leg(to, into, lane, exit).reverse();
    if (Math.abs(start[1] - into) < 1) {
      return back;
    }
    return [[wall, start[1]], [wall, into], ...back];
  };

  // Up the gap beside the column the lanes keep to it, as along a wall:
  // clear of the lanes down the house's wall, see `besideGapFor`.
  const columnLane = (lane: number) => column!.x - wallLane + lane;
  // The ground: the gap under the lowest rows, the column's ends where the
  // house's does, see `layoutLook`.
  const ground = column
    ? Math.max(
        ...sized.filter(inColumn).map((box) => box.y + box.height),
        ...layout.outside!.parts.flatMap((part) =>
          part.empty ? [part.empty.y + part.empty.height] : [],
        ),
      ) +
      rowGap / 2
    : 0;

  /** From an icon in the column, to the gap beside it and down to the ground. */
  const outOfColumn = (point: Point, lane: number, exit: number): Point[] => {
    const away = leg(point, gapUnder(point) + lane, lane, exit);
    const under = away[away.length - 1]![1];
    return [
      ...away,
      [columnLane(lane), under],
      [columnLane(lane), ground + lane],
    ];
  };

  /** From the ground beside the column, up the gap and into `to` in it. */
  const intoColumn = (
    start: Point,
    to: Point,
    lane: number,
    exit: number,
  ): Point[] => {
    const into = gapUnder(to) + lane;
    const back = leg(to, into, lane, exit).reverse();
    if (Math.abs(start[1] - into) < 1) {
      return back;
    }
    return [[columnLane(lane), start[1]], [columnLane(lane), into], ...back];
  };

  /** From the ground beside the column into `to` anywhere else. */
  const fromGround = (
    to: Point,
    toNode: boolean,
    lane: number,
    exit: number,
  ): Point[] => {
    const start: Point = [columnLane(lane), ground + lane];
    return onward(
      start,
      to,
      toNode,
      lane,
      exit,
      wallFor(start, to, toNode, lane),
    );
  };

  /** From the gap under a row anywhere else, to the ground beside the column. */
  const toGround = (start: Point, lane: number): Point[] => {
    const on: Point = [columnLane(lane), ground + lane];
    if (Math.abs(start[1] - on[1]) < 1) {
      return [on];
    }
    const wall = wallFor(start, on, false, lane);
    return [[wall, start[1]], [wall, on[1]], on];
  };

  return {
    /**
     * A line of its own, from `from` to `to`. Straight there unless that
     * runs through words, or through the icon of another device: one in
     * between hides the middle of the line, and looks like a hop on it.
     */
    line: (
      from: Point,
      to: Point,
      toNode: boolean,
      key: string,
      others: readonly Words[] = [],
    ) => {
      const lane = laneOf(key);
      const exit = exitOf(key);
      const fromOutside = outside(from);
      const toOutside = !toNode && outside(to);

      // Between the house and the column: along the ground, always. Built
      // from the column's end, and turned around for a line into it.
      if (fromOutside !== toOutside) {
        const points = fromOutside
          ? [
              ...outOfColumn(from, lane, exit),
              ...fromGround(to, toNode, lane, exit),
            ]
          : [
              ...outOfColumn(to, lane, exit),
              ...fromGround(from, false, lane, exit),
            ].reverse();
        return { d: around(points), end: endOf(points) };
      }

      // A line to an area drawn apart keeps clear of every other room too,
      // not only of its words: it stands apart from them.
      const toApart = [from, ...(toNode ? [] : [to])].some((point) =>
        apart.some((box) => within(point, box)),
      );
      const rooms = toApart
        ? sized.filter((box) => !within(from, box) && !within(to, box))
        : [];
      const clear = !through(from, to, [...words, ...others, ...rooms]);

      // Within the column, as within the house: straight there when clear,
      // else around by the gap beside it.
      if (fromOutside) {
        if (clear) {
          return direct(from, to);
        }

        const away = leg(from, gapUnder(from) + lane, lane, exit);
        const points = [
          ...away,
          ...intoColumn(away[away.length - 1]!, to, lane, exit),
        ];
        return { d: around(points), end: endOf(points) };
      }

      if (clear) {
        return direct(from, to);
      }

      const wall = wallFor(from, to, toNode, lane);
      const away = leg(from, gapUnder(from) + lane, lane, exit);
      const points = [
        ...away,
        ...onward(away[away.length - 1]!, to, toNode, lane, exit, wall),
      ];
      return { d: around(points), end: endOf(points) };
    },

    /**
     * Where the trunk of a room to a hub starts: in the gap under its row,
     * at the side of the room it leaves by. Toward the hub when that is in
     * the same row, toward its wall otherwise.
     */
    port: (from: Point, to: Point, key: string): Point => {
      const lane = laneOf(key);
      const own = sized.find((box) => within(from, box));
      const gap = gapUnder(from) + lane;
      if (!own) {
        return [from[0] + lane, gap];
      }
      // Out of No room yet every line leaves left, see `leg`: the trunk
      // starts where they come down, not back under the corner.
      if (own === corner) {
        return [corner.x - rowGap / 2 + lane, gap];
      }

      // From the middle of the room, not the device: every device of the
      // room joins one trunk, so they all leave by the same side.
      const middle: Point = [own.x + own.width / 2, from[1]];
      const sameRow = Math.abs(gap - (gapUnder(to) + lane)) < 1;
      const leftSide = own.x + GAP / 2 + lane;
      const rightSide = own.x + own.width - GAP / 2 + lane;
      // Out of the column toward the gap beside it, unless the hub is on
      // its row. Out of the house to the column by the wall to the ground.
      if (outside(from) || outside(to)) {
        const toward = outside(from)
          ? outside(to) && sameRow
            ? to[0]
            : column!.x
          : wallFor(middle, [columnLane(lane), ground + lane], false, lane);
        return [toward < middle[0] ? leftSide : rightSide, gap];
      }

      const toward = sameRow ? to[0] : wallFor(middle, to, false, lane);
      return [toward < own.x + own.width / 2 ? leftSide : rightSide, gap];
    },

    /** A device's own part of a line to a hub: down out of its room, to the port. */
    toPort: (from: Point, port: Point, key: string) => {
      const lane = laneOf(key);
      const points: Point[] = [...leg(from, port[1], lane, exitOf(key)), port];
      return { d: around(points), end: endOf(points) };
    },

    /** The trunk, from the port of the room of `from` to the hub. */
    trunk: (port: Point, to: Point, key: string, from: Point): string => {
      const lane = laneOf(key);
      const exit = exitOf(key);
      // Out of the column, into it, or within it: as a line of its own.
      if (outside(from) && outside(to)) {
        return around([port, ...intoColumn(port, to, lane, exit)]);
      }
      if (outside(from)) {
        return around([
          port,
          [columnLane(lane), port[1]],
          [columnLane(lane), ground + lane],
          ...fromGround(to, false, lane, exit),
        ]);
      }
      if (outside(to)) {
        const on = toGround(port, lane);
        return around([
          port,
          ...on,
          ...intoColumn(on[on.length - 1]!, to, lane, exit),
        ]);
      }

      const wall = wallFor(port, to, false, lane);
      return around([
        port,
        ...onward(port, to, false, lane, exitOf(key), wall),
      ]);
    },
  };
};

/** Where what No room yet says at its foot starts. */
const footTop = (corner: Box): number =>
  corner.y + corner.height - CORNER_PAD - CORNER_FOOT;

/**
 * The words on the picture no line may run through: the name and count of
 * every room, all of an empty room that says so, the name of a floor over
 * its rooms, what an empty floor says across it, what stands over the
 * areas on no floor, what Outside says over its areas, No room yet's name
 * and what it says at its foot, and the title and the names in the box of
 * nodes.
 */
export const lineWords = (
  layout: Layout,
  corner: Box | undefined,
  nodes: ConnectionsPicture["nodes"],
): Words[] => [
  // An empty room says so under its name: all of it is words. A name that
  // wraps takes its lines more.
  ...layout.tiles.map((tile) => ({
    x: tile.x,
    y: tile.y,
    width: tile.width,
    height:
      tile.area.devices.length > 0
        ? TILE_HEAD + firstRowOf(tile.area, tile.width) - FIRST_ROW
        : tile.height,
  })),
  ...layout.rails
    .filter((rail) => rail.above)
    .map((rail) => ({
      x: rail.above!.x,
      y: rail.y,
      width: rail.above!.width,
      height: RAIL_HEAD,
    })),
  ...layout.emptyFloors.map((empty) => ({
    x: empty.x,
    y: empty.y,
    width: empty.width,
    height: empty.height,
  })),
  ...(layout.looseHead ? [layout.looseHead] : []),
  // What is outside says over its areas: its title, a floor's name, a floor
  // without areas yet. And a storey that has everything outside.
  ...(layout.outside
    ? [
        layout.outside.head,
        ...layout.outside.parts.flatMap((part) =>
          [part.caption, part.empty].filter(
            (box): box is Box => box !== undefined,
          ),
        ),
      ]
    : []),
  ...(layout.nothingInside ?? []).map(({ x, y, width, height }) => ({
    x,
    y,
    width,
    height,
  })),
  ...(corner
    ? [
        { ...corner, height: TILE_HEAD },
        // From where a line under its last row may run, see `leg`.
        {
          ...corner,
          y: footTop(corner) - REACH + WORD_CLEAR,
          height:
            corner.y + corner.height - (footTop(corner) - REACH + WORD_CLEAR),
        },
      ]
    : []),
  ...(nodes
    ? [
        { ...nodes.box, height: NODES_HEAD },
        // The names, right of their icons: a line comes in from the left.
        {
          ...nodes.box,
          x: nodes.box.x + INSET_X + ICON + 4,
          width: nodes.box.width - INSET_X - ICON - 4,
        },
      ]
    : []),
];

/**
 * The nodes without a device, in a box under everything else: the house,
 * the areas on no floor and No room yet keep their places.
 */
const placeNodesUnder = (
  layout: Layout,
  nodes: ConnectionNode[],
  lanesUnder: number,
): Pick<ConnectionsPicture, "nodes" | "corner"> => {
  if (nodes.length === 0) {
    return { nodes: undefined, corner: layout.corner };
  }

  const left = Math.min(
    ...layout.tiles.map((tile) => tile.x),
    layout.corner?.x ?? Infinity,
  );
  const right = Math.max(
    ...layout.tiles.map((tile) => tile.x + tile.width),
    layout.corner ? layout.corner.x + layout.corner.width : 0,
  );
  const sorted = sortNodes(nodes);
  // As wide as the house allows, but never under its narrowest: its rows
  // are measured for that.
  const width = Math.max(
    NODES_WIDTH,
    Math.min(right - left, nodesWidth(sorted)),
  );
  const rows = sorted.map(
    (node) => NODES_ROW + NAME_LINE * (linesOf(node.name, width) - 1),
  );
  const box = {
    x: left,
    // Under what is drawn, above the air under it: the lanes of the gap
    // over it, picked, clear of its title.
    y: layout.height - AIR_UNDER + Math.max(NODES_GAP, lanesUnder),
    width,
    height: NODES_HEAD + rows.reduce((sum, row) => sum + row, 0) + NODES_FOOT,
  };
  return {
    nodes: { box, icons: placeRows(box, sorted, rows) },
    corner: layout.corner,
  };
};

/** Where a network reaches Home Assistant first, then by name. */
const sortNodes = (nodes: readonly ConnectionNode[]): ConnectionNode[] =>
  [...nodes].sort(
    (one, other) =>
      Number(other.home) - Number(one.home) ||
      one.name.localeCompare(other.name),
  );

/** Wider than a column, wider still for a long name, up to the limit. */
const nodesWidth = (sorted: readonly ConnectionNode[]): number =>
  Math.min(
    NODES_WIDEST,
    Math.max(
      NODES_WIDTH,
      Math.ceil(Math.max(...sorted.map((node) => widthOf(node.name)))) +
        NODES_BESIDE,
    ),
  );

/** Each node in its row of the box, the middle of its icon. */
const placeRows = (
  box: Box,
  sorted: readonly ConnectionNode[],
  rows: readonly number[],
): PlacedNode[] => {
  let y = box.y + NODES_HEAD;
  return sorted.map((node, index) => {
    const row = rows[index]!;
    const placed = {
      node,
      x: box.x + INSET_X + ICON / 2,
      y: y + row / 2,
      height: row,
    };
    y += row;
    return placed;
  });
};

/**
 * The nodes without a device, in a box beside the house, level with No
 * room yet: what has no room stands together. The box stands nearest the
 * house and No room yet moves beyond it, so the lines to the box cross no
 * box they have nothing to do with. Where a network reaches Home Assistant
 * first, then by name.
 */
const placeNodes = (
  layout: Layout,
  nodes: ConnectionNode[],
): Pick<ConnectionsPicture, "nodes" | "corner"> => {
  if (nodes.length === 0) {
    return { nodes: undefined, corner: layout.corner };
  }

  const sorted = sortNodes(nodes);
  const width = nodesWidth(sorted);
  const rows = sorted.map(
    (node) => NODES_ROW + NAME_LINE * (linesOf(node.name, width) - 1),
  );
  const height =
    NODES_HEAD + rows.reduce((sum, row) => sum + row, 0) + NODES_FOOT;

  // In the place of No room yet, unless the areas on no floor stand in
  // that column under it and the box would reach them: then beyond it all.
  const head = layout.looseHead?.beside ? layout.looseHead : undefined;
  const fits =
    layout.corner !== undefined &&
    (head === undefined || layout.corner.y + height + 24 <= head.y);
  const box = fits
    ? { x: layout.corner!.x, y: layout.corner!.y, width, height }
    : {
        // The house's width has room after its last column already.
        x: layout.width - 20 + NODES_GAP,
        y:
          layout.corner?.y ??
          Math.min(104, ...layout.tiles.map((tile) => tile.y)),
        width,
        height,
      };
  const corner =
    fits && layout.corner
      ? { ...layout.corner, x: box.x + box.width + NODES_GAP }
      : layout.corner;

  return { nodes: { box, icons: placeRows(box, sorted, rows) }, corner };
};
