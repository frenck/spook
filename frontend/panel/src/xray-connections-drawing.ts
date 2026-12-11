/**
 * How the Connections lens draws every line, of the whole home, a floor or
 * a room: which goes on top, which steps forward, and in which order the
 * keyboard walks them. One look for all three: a line to a hub is a tube
 * on each of them, and says the same.
 *
 * Every line at full strength, at rest. Width and dots already say how
 * strong, so nothing is thinned to rank it: the order they are drawn in
 * ranks them. A device's own hop first, then the lines to a hub, then the
 * backbone with its halo, and what is wrong last, on top of everything.
 *
 * Plain functions of what they get, like the rest of X-ray.
 */
import type { XrayLinkStrength } from "@spook/shared/websocket/xray-focus";
import {
  isWeak,
  type ConnectionNode,
  type ConnectedDevice,
  type HomeLine,
} from "./xray-connections";

/**
 * What the drawing needs of a line, wherever it is drawn: the whole
 * home's `HomeLine`, a floor's or a room's `Line`.
 */
export interface LineLook {
  key: string;
  /** Its network: `hub` for a hub whose own network nobody reads. */
  protocol: string;
  strength: XrayLinkStrength;
  probably: boolean;
  /** To its hub: drawn as a tube. */
  throughHub: boolean;
  /** On a line to a hub, what its network says of it. */
  status: string | undefined;
  /** A hop of the backbone: drawn on a halo. Only the whole home says. */
  backbone?: boolean;
}

/** Just off the icon at the device end of a line, and which way it leaves. */
export interface LineEnd {
  x: number;
  y: number;
  /** In degrees. */
  angle: number;
}

/** A line, placed on a picture. */
export interface DrawnLine<Line extends LineLook = LineLook> {
  line: Line;
  /** Its own part: all of it, unless it joins a trunk. */
  d: string;
  /** The trunk it joins, by key. */
  trunk?: string;
  /** Where what its network says of it goes. */
  end: LineEnd;
}

/** The part a room's lines to one hub share, drawn once. */
export interface DrawnTrunk {
  key: string;
  protocol: string;
  /** The keys of its lines. */
  lines: string[];
  d: string;
}

/** What a picture draws of its lines: each line's own part, and the trunks. */
export interface LinePicture<Line extends LineLook = LineLook> {
  lines: DrawnLine<Line>[];
  trunks: DrawnTrunk[];
}

/** What a line's network says of it that is not fine. */
const WRONG_STATUS: ReadonlySet<string> = new Set([
  "unreachable",
  "issue",
  "one_way",
]);

/** Whether a line says something is wrong: weak, or its network's word. */
export const isWrong = (line: LineLook): boolean =>
  isWeak(line.strength) ||
  (line.status !== undefined && WRONG_STATUS.has(line.status));

/**
 * Where a line goes in the order it is drawn in, the lowest first: a
 * device's own hop, a line to a hub, the backbone, and what is wrong.
 */
export const rankOf = (line: LineLook): 0 | 1 | 2 | 3 => {
  if (isWrong(line)) {
    return 3;
  }
  if (line.throughHub) {
    return 1;
  }
  return line.backbone ? 2 : 0;
};

/** What is drawn of a line: its own part, or the trunk it shares. */
export type Stroke<Line extends LineLook = LineLook> =
  | { kind: "line"; placed: DrawnLine<Line>; rank: number }
  | { kind: "trunk"; trunk: DrawnTrunk; rank: number };

/**
 * Every stroke in the order it is drawn in. A trunk is drawn with the
 * lines to a hub, never with what is wrong: what one device on it says
 * is said on that device's own part.
 */
export const strokesOf = <Line extends LineLook>(
  picture: LinePicture<Line>,
): Stroke<Line>[] =>
  [
    ...picture.lines.map((placed): Stroke<Line> => ({
      kind: "line",
      placed,
      rank: rankOf(placed.line),
    })),
    ...picture.trunks.map((trunk): Stroke<Line> => ({
      kind: "trunk",
      trunk,
      rank: 1,
    })),
  ]
    // A stable sort: in a rank, the order of the picture stays.
    .sort((one, other) => one.rank - other.rank);

/** Whether a stroke is drawn as a tube: a line to a hub, or a trunk. */
export const isTube = (stroke: Stroke): boolean =>
  stroke.kind === "trunk" || stroke.placed.line.throughHub;

/**
 * Every stroke in the order its hit stacks, the lowest first: as the lines
 * are drawn at rest, rank by rank, and in a rank the tubes over the rest.
 * A live reading that makes a line weak lifts its hit over others.
 */
export const hitOrder = <Line extends LineLook>(
  picture: LinePicture<Line>,
): Stroke<Line>[] =>
  strokesOf(picture).sort(
    (one, other) =>
      one.rank - other.rank || Number(isTube(one)) - Number(isTube(other)),
  );

/**
 * The lines in the order the keyboard walks them: the order of the
 * picture, floor by floor, room by room, device by device, then line by
 * line of a device. `placeOf` says where a line's device is in that order.
 */
export const walkOrder = <Line extends LineLook>(
  lines: readonly DrawnLine<Line>[],
  placeOf: (line: Line) => number | undefined,
): DrawnLine<Line>[] =>
  lines
    .map((placed, index) => ({
      placed,
      index,
      place: placeOf(placed.line) ?? Infinity,
    }))
    .sort((one, other) => one.place - other.place || one.index - other.index)
    .map(({ placed }) => placed);

/** The lines that start or end at a device: what pointing at it pulls forward. */
export const linesOf = <Line extends LineLook>(
  lines: readonly Line[],
  endsOf: (line: Line) => readonly (string | undefined)[],
  device: string,
): string[] =>
  lines.filter((line) => endsOf(line).includes(device)).map((line) => line.key);

/** The devices at the ends of a line of the whole home. */
export const homeEnds = (line: HomeLine): (string | undefined)[] => [
  line.from,
  line.to,
];

/**
 * The next pick of a tap on these lines, topmost first: the first, or the
 * one after the picked one. After the last, nothing: the tap lets go.
 */
export const nextPick = (
  under: readonly string[],
  picked: string | undefined,
): { key: string; index: number; count: number } | undefined => {
  const at = picked === undefined ? -1 : under.indexOf(picked);
  const index = at + 1;
  return index < under.length
    ? { key: under[index]!, index, count: under.length }
    : undefined;
};

/** How far a picked line's ends keep from its floating card. */
export const CARD_CLEARANCE = 24;
/** Between the bars over the picture and the card under them. */
export const CARD_GAP = 8;

/**
 * Where the card of a picked line floats on a phone, the same on the
 * whole home, a floor and a room: right under the bars pinned over the
 * picture. Then the picture moves down, just enough for both ends of the
 * line to come out from under it. Never up: the ends would slide under
 * the bars. All on the screen, in pixels.
 */
export const cardPlacement = ({
  barsBottom,
  cardHeight,
  ends,
}: {
  /** The foot of the lowest bar pinned over the picture. */
  barsBottom: number;
  cardHeight: number;
  /** Where the line's ends are, down the screen. */
  ends: readonly number[];
}): { top: number; panDown: number } => {
  const top = barsBottom + CARD_GAP;
  const clear = top + cardHeight + CARD_CLEARANCE;
  const highest = Math.min(...ends);

  return {
    top,
    panDown: ends.length > 0 ? Math.max(0, clear - highest) : 0,
  };
};

/** The far end of a line, by name: a device, or a node without one. */
export const farEnd = (
  line: HomeLine,
  devices: ReadonlyMap<string, ConnectedDevice>,
  nodes: readonly ConnectionNode[],
): string =>
  line.to === undefined
    ? (nodes.find((node) => node.key === line.node)?.name ?? line.node ?? "")
    : (devices.get(line.to)?.name ?? line.to);

// Width and dots say how strong. A tube is as wide as its two rails and
// the hollow between: how strong is not known of all of its way.
const WIDTH = { strong: 2.24, medium: 1.28, weak: 1.76, none: 1.76 };
export const TUBE = 4.5;
export const TUBE_CORE = 2;
export const widthOf = (strength: string | null | undefined): number =>
  WIDTH[(strength ?? "medium") as keyof typeof WIDTH] ?? 1.28;
/** The halo that lifts a line of the backbone off a tile, beyond the line. */
export const HALO = 3.5;

/**
 * The one line pulled forward is drawn again over all: this much heavier,
 * on a halo of the canvas this much wider.
 */
export const EMPHASIS = 1.6;
export const EMPHASIS_HALO = 6;

/**
 * How far from its middle a line reaches at most, in any state: picked,
 * a tube on its halo. What no word may come nearer than.
 */
export const REACH = (TUBE * EMPHASIS + EMPHASIS_HALO) / 2;

const DASH: Partial<Record<string, string>> = { weak: "0.1 6", none: "7 6" };
// A tube has square ends, so it is hollow to the end: its dots are short
// pieces, as long as it is wide, or they would be gone.
const TUBE_DASH: Partial<Record<string, string>> = {
  weak: "4 6",
  none: "9 7",
};
export const dashOf = (
  strength: string | null | undefined,
  probably: boolean,
  tube = false,
): string | undefined =>
  (tube ? TUBE_DASH : DASH)[strength ?? ""] ?? (probably ? "6 5" : undefined);

/**
 * What a network says of a line to a hub, as a shape at the device end of
 * its own part, never on a trunk: what one device says is not said of all.
 * Not reached a cross, trouble a hollow triangle, one way an arrowhead
 * toward the hub. Reached says nothing: that is how it should be.
 */
export const STATUS_SHAPES: Partial<Record<string, string>> = {
  unreachable: "M-3.5 -3.5L3.5 3.5M3.5 -3.5L-3.5 3.5",
  issue: "M0 -4.6L4.6 3.6H-4.6Z",
  one_way: "M-2.5 -4.5L3.5 0L-2.5 4.5",
};
