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
  COLUMN_WIDTH,
  type Box,
  type DrawnArea,
  type DrawnDevice,
  type Layout,
  type Sizes,
} from "./xray";
import {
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

/** Everything the lens draws on the house: icons, marks, the backbone. */
export const placeConnections = (
  layout: Layout,
  connections: Connections,
  noRoom: DrawnDevice[],
): ConnectionsPicture => {
  const icons: PlacedIcon[] = [];
  const marks: PlacedMark[] = [];
  const { nodes, corner } = placeNodes(layout, connections.nodes);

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
  for (const backbone of connections.backbones) {
    const from = at.get(backbone.from);
    const to =
      backbone.to === undefined
        ? nodeAt.get(backbone.node ?? "")
        : at.get(backbone.to);
    if (from && to) {
      lines.push({ backbone, d: curve(from, to) });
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

  const sorted = [...nodes].sort(
    (one, other) =>
      Number(other.home) - Number(one.home) ||
      one.name.localeCompare(other.name),
  );
  const longest = Math.max(...sorted.map((node) => widthOf(node.name)));
  const width = Math.min(
    NODES_WIDEST,
    Math.max(NODES_WIDTH, Math.ceil(longest) + NODES_BESIDE),
  );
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

  let y = box.y + NODES_HEAD;
  const icons = sorted.map((node, index) => {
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
  return { nodes: { box, icons }, corner };
};
