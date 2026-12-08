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
  type Box,
  type DrawnArea,
  type DrawnDevice,
  type Layout,
  type Sizes,
} from "./xray";
import {
  PROTOCOLS,
  WAYS,
  type Backbone,
  type ConnectionNode,
  type Connections,
  type ConnectedDevice,
  type Way,
} from "./xray-connections";

/** The side of a device's icon. */
export const ICON = 22;
/** An icon and the gap after it. */
const ICON_PITCH = 26;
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
/** Under the last row, to the bottom of a tile. */
const BOTTOM = 22;
/** What No room yet says under its icons. */
const CORNER_FOOT = 18;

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

/** A hop of the backbone, drawn. */
export interface PlacedBackbone {
  backbone: Backbone;
  d: string;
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
  lines: PlacedBackbone[];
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
 * Where the runs of a tile go, from its top left, in a box this wide. A
 * run that does not fit on what is left of a row starts a new row, and one
 * longer than a whole row goes on over the next.
 */
const placeRuns = (
  devices: DrawnDevice[],
  connections: Connections,
  width: number,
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
      const y = FIRST_ROW + row * ROW_PITCH;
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

/** How tall a tile is with its runs. */
const heightFor = (rows: number): number =>
  FIRST_ROW + (rows - 1) * ROW_PITCH + ICON / 2 + BOTTOM;

/**
 * The sizes the house is laid out with, for these connections: its tiles,
 * and the corner of the devices in no room yet, a column beside it.
 */
export const connectionSizes = (
  connections: Connections,
  noRoom: DrawnDevice[],
): Sizes => ({
  tile: (area: DrawnArea, width: number) =>
    heightFor(placeRuns(area.devices, connections, width).rows),
  // The corner says how to give them a room under its icons.
  corner: () =>
    heightFor(placeRuns(noRoom, connections, COLUMN_WIDTH).rows) + CORNER_FOOT,
});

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
/**
 * Along a wall, a line keeps to the middle between the wall and the rooms,
 * clear of a floor's name over its rooms and of the words outside.
 */
const WALL_LANE = 8;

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

/** A path through these points, its corners rounded. */
const around = (points: readonly [number, number][]): string => {
  const kept = points.filter(
    (point, index) =>
      index === 0 ||
      point[0] !== points[index - 1]![0] ||
      point[1] !== points[index - 1]![1],
  );
  let d = `M${round(kept[0]![0])} ${round(kept[0]![1])}`;
  for (let index = 1; index < kept.length - 1; index++) {
    const [x, y] = kept[index]!;
    const [px, py] = kept[index - 1]!;
    const [nx, ny] = kept[index + 1]!;
    const into = Math.min(TURN, Math.hypot(x - px, y - py) / 2);
    const out = Math.min(TURN, Math.hypot(nx - x, ny - y) / 2);
    const inX = x - Math.sign(x - px) * into;
    const inY = y - Math.sign(y - py) * into;
    const outX = x + Math.sign(nx - x) * out;
    const outY = y + Math.sign(ny - y) * out;
    d += `L${round(inX)} ${round(inY)}Q${round(x)} ${round(y)} ${round(outX)} ${round(outY)}`;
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
    ? placeNodesUnder(layout, connections.nodes)
    : placeNodes(layout, connections.nodes);

  const boxes = layout.tiles.map((tile) => ({
    key: tile.area.id,
    x: tile.x,
    y: tile.y,
    width: tile.width,
    devices: tile.area.devices,
  }));
  if (corner) {
    boxes.push({ key: "", ...corner, devices: noRoom });
  }

  for (const box of boxes) {
    const placed = placeRuns(box.devices, connections, box.width);
    for (const icon of placed.icons) {
      icons.push({ ...icon, x: box.x + icon.x, y: box.y + icon.y });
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
    icons.map((icon) => [icon.device.id, [icon.x, icon.y] as [number, number]]),
  );
  const nodeAt = new Map(
    (nodes?.icons ?? []).map((icon) => [
      icon.node.key,
      [icon.x, icon.y] as [number, number],
    ]),
  );
  const lines: PlacedBackbone[] = [];
  const route = options.under
    ? routing(
        layout,
        boxes,
        corner,
        nodes,
        PROTOCOLS.filter((protocol) =>
          connections.backbones.some(
            (backbone) => backbone.protocol === protocol,
          ),
        ),
      )
    : undefined;
  for (const backbone of connections.backbones) {
    const from = at.get(backbone.from);
    const toNode = backbone.to === undefined;
    const to = toNode ? nodeAt.get(backbone.node ?? "") : at.get(backbone.to!);
    if (from && to) {
      lines.push({
        backbone,
        d: route ? route(from, to, toNode, backbone.protocol) : curve(from, to),
      });
    }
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
    nodes,
    corner,
  };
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
 */
const routing = (
  layout: Layout,
  boxes: readonly { x: number; y: number; width: number; height?: number }[],
  corner: Box | undefined,
  nodes: ConnectionsPicture["nodes"],
  ways: readonly string[],
) => {
  const words = lineWords(layout, corner, nodes);

  // Spread out as far as a lane may go, closer when there are many.
  const spacing =
    ways.length > 1 ? Math.min(LANE, LANES_SPREAD / (ways.length - 1)) : 0;
  const laneOf = (protocol: string) =>
    (ways.indexOf(protocol) - (ways.length - 1) / 2) * spacing;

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
  const left = Math.min(...all.map((box) => box.x));
  const right = Math.max(...all.map((box) => box.x + box.width));
  const sized: Box[] = layout.tiles.map((tile) => ({
    x: tile.x,
    y: tile.y,
    width: tile.width,
    height: tile.height,
  }));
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
    // As low as anything beside it in the row reaches, like No room yet.
    const ownBottom = own.y + own.height;
    const bottom = Math.max(
      ...sized
        .filter((box) => box.y < ownBottom && box.y + box.height > own.y)
        .map((box) => box.y + box.height),
    );
    return bottom + GAP / 2;
  };

  /**
   * From an icon down to the gap under its row, in its network's lane: the
   * icon under it in the same column may be of another network, with a
   * line of its own down. Out of No room yet it goes sideways first, into
   * the gap left of it: what it says is at its foot.
   */
  const leg = (
    point: [number, number],
    gap: number,
    lane: number,
  ): [number, number][] => {
    if (corner && within(point, corner)) {
      const side = corner.x - GAP / 2 + lane;
      return [point, [side, point[1]], [side, gap]];
    }
    const down = point[0] + lane;
    return [point, [down, point[1]], [down, gap]];
  };

  return (
    from: [number, number],
    to: [number, number],
    toNode: boolean,
    protocol: string,
  ): string => {
    if (!through(from, to, words)) {
      return curve(from, to);
    }

    const lane = laneOf(protocol);
    const wallLeft = left - WALL_LANE + lane;
    const wallRight = right + WALL_LANE - lane;
    const wall =
      toNode ||
      Math.abs(from[0] - wallLeft) + Math.abs(to[0] - wallLeft) <=
        Math.abs(from[0] - wallRight) + Math.abs(to[0] - wallRight)
        ? wallLeft
        : wallRight;
    const out = gapUnder(from) + lane;
    const away = leg(from, out, lane);

    if (toNode) {
      return around([...away, [wall, out], [wall, to[1]], to]);
    }
    const into = gapUnder(to) + lane;
    const back = leg(to, into, lane).reverse();
    if (Math.abs(out - into) < 1) {
      return around([...away, ...back]);
    }
    return around([...away, [wall, out], [wall, into], ...back]);
  };
};

/**
 * The words on the picture no line may run through: the name and count of
 * every room, all of an empty room that says so, the name of a floor over
 * its rooms, what an empty floor says across it, what stands over the
 * areas on no floor, No room yet's name and what it says at its foot, and
 * the title and the names in the box of nodes.
 */
export const lineWords = (
  layout: Layout,
  corner: Box | undefined,
  nodes: ConnectionsPicture["nodes"],
): Words[] => [
  // An empty room says so under its name: all of it is words.
  ...layout.tiles.map((tile) => ({
    x: tile.x,
    y: tile.y,
    width: tile.width,
    height: tile.area.devices.length > 0 ? TILE_HEAD : tile.height,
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
  ...(corner
    ? [
        { ...corner, height: TILE_HEAD },
        {
          ...corner,
          y: corner.y + corner.height - CORNER_FOOT - BOTTOM,
          height: CORNER_FOOT + BOTTOM,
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
    // Under what is drawn, above the air under it.
    y: layout.height - AIR_UNDER + NODES_GAP,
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
