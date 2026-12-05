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
  type DrawnArea,
  type DrawnDevice,
  type Layout,
  type Sizes,
} from "./xray";
import {
  WAYS,
  type Backbone,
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

export interface ConnectionsPicture {
  icons: PlacedIcon[];
  marks: PlacedMark[];
  lines: PlacedBackbone[];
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

  const boxes = layout.tiles.map((tile) => ({
    key: tile.area.id,
    x: tile.x,
    y: tile.y,
    width: tile.width,
    devices: tile.area.devices,
  }));
  if (layout.corner) {
    boxes.push({ key: "", ...layout.corner, devices: noRoom });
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
  const lines: PlacedBackbone[] = [];
  for (const backbone of connections.backbones) {
    const from = at.get(backbone.from);
    const to = at.get(backbone.to);
    if (from && to) {
      lines.push({ backbone, d: curve(from, to) });
    }
  }

  return { icons, marks, lines };
};
