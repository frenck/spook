/**
 * No line runs through a word, or touches one: not at rest, and not picked,
 * when it is drawn heavier on a halo of the canvas. On the biggest home of
 * the backend's cases, the whole home at a phone's width and two of a
 * desktop's, and a floor and a room of it.
 *
 * Measured on the layout, the way the page places it: every box of words
 * the picture puts somewhere, against every stretch of every line, as wide
 * as it is ever drawn. jsdom lays nothing out, so where the words of a box
 * sit in it is read from the classes that place them, written out below.
 */
import type { XrayConnections } from "@spook/shared/websocket/xray-connections";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import { describe, expect, it } from "vitest";
import { readHome, type DrawnArea } from "../src/xray";
import { connectionsFromAnswer } from "../src/xray-connections-answer";
import {
  EMPHASIS,
  EMPHASIS_HALO,
  TUBE,
  widthOf,
  type DrawnLine,
  type DrawnTrunk,
  type LineLook,
} from "../src/xray-connections-drawing";
import { layoutFloor, NAME_WIDTH } from "../src/xray-connections-floor-layout";
import {
  connectionSizes,
  placeConnections,
} from "../src/xray-connections-layout";
import { layoutLook } from "../src/xray-look-layout";
import { loadCases, recordedFloor, recordedRoom } from "./connections-cases";

const CASES = loadCases();
const [, big] = Object.entries(CASES.cases)
  .filter(([, each]) => each.scope.kind === "home" && each.answer !== null)
  .sort(
    ([, one], [, other]) =>
      other.answer!.lines.length - one.answer!.lines.length,
  )[0]!;
const answer = big.answer as XrayConnections;
const overview = CASES.overviews[big.overview]!;
const links = CASES.links[big.links] as XrayLinks;
const home = readHome(overview);

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Point = [number, number];

/** A path as the points it goes through, its curves in short steps. */
const pointsOf = (d: string): Point[][] => {
  const paths: Point[][] = [];
  let points: Point[] = [];
  let at: Point = [0, 0];
  for (const [, command, rest] of d.matchAll(/([MLQCHV])([^MLQCHV]*)/gu)) {
    const numbers = (rest!.match(/-?\d+(?:\.\d+)?/gu) ?? []).map(Number);
    if (command === "M") {
      if (points.length > 1) paths.push(points);
      at = [numbers[0]!, numbers[1]!];
      points = [at];
    } else if (command === "L") {
      at = [numbers[0]!, numbers[1]!];
      points.push(at);
    } else if (command === "H") {
      at = [numbers[0]!, at[1]];
      points.push(at);
    } else if (command === "V") {
      at = [at[0], numbers[0]!];
      points.push(at);
    } else {
      const controls: Point[] = [];
      for (let index = 0; index < numbers.length; index += 2) {
        controls.push([numbers[index]!, numbers[index + 1]!]);
      }
      const from = at;
      const [c1, c2, end] =
        command === "Q"
          ? [controls[0]!, controls[0]!, controls[1]!]
          : [controls[0]!, controls[1]!, controls[2]!];
      for (let step = 1; step <= 16; step++) {
        const t = step / 16;
        const u = 1 - t;
        // A quadratic as a cubic: its one control twice, two thirds there.
        const [k1, k2] =
          command === "Q"
            ? [
                [
                  from[0] + (2 / 3) * (c1[0] - from[0]),
                  from[1] + (2 / 3) * (c1[1] - from[1]),
                ],
                [
                  end[0] + (2 / 3) * (c2[0] - end[0]),
                  end[1] + (2 / 3) * (c2[1] - end[1]),
                ],
              ]
            : [c1, c2];
        points.push([
          u ** 3 * from[0] +
            3 * u * u * t * k1[0]! +
            3 * u * t * t * k2[0]! +
            t ** 3 * end[0],
          u ** 3 * from[1] +
            3 * u * u * t * k1[1]! +
            3 * u * t * t * k2[1]! +
            t ** 3 * end[1],
        ]);
      }
      at = end;
    }
  }
  if (points.length > 1) paths.push(points);
  return paths;
};

/** How far a stretch from a to b stays from a box: 0 inside it. */
const distance = (a: Point, b: Point, box: Box): number => {
  // Near enough: a stretch is short, a few pixels at most on a curve.
  const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
  let nearest = Infinity;
  for (let step = 0; step <= steps; step++) {
    const x = a[0] + ((b[0] - a[0]) * step) / steps;
    const y = a[1] + ((b[1] - a[1]) * step) / steps;
    const dx = Math.max(box.x - x, 0, x - (box.x + box.width));
    const dy = Math.max(box.y - y, 0, y - (box.y + box.height));
    nearest = Math.min(nearest, Math.hypot(dx, dy));
  }
  return nearest;
};

/** Half of what a line is drawn as at its widest: picked, on its halo. */
const reachOf = (line: LineLook | undefined): number =>
  ((line === undefined || line.throughHub ? TUBE : widthOf(line.strength)) *
    EMPHASIS +
    EMPHASIS_HALO) /
  2;

/** Every stretch that comes nearer a box of words than it may, said. */
const touching = (
  words: { name: string; box: Box }[],
  lines: DrawnLine[],
  trunks: DrawnTrunk[],
): string[] => {
  const strokes = [
    ...lines.map((placed) => ({
      key: placed.line.key,
      d: placed.d,
      reach: reachOf(placed.line),
    })),
    ...trunks.map((trunk) => ({
      key: `trunk ${trunk.key}`,
      d: trunk.d,
      reach: reachOf(undefined),
    })),
  ];
  const said: string[] = [];
  for (const stroke of strokes) {
    for (const path of pointsOf(stroke.d)) {
      for (const { name, box } of words) {
        let nearest = Infinity;
        for (let index = 1; index < path.length; index++) {
          nearest = Math.min(
            nearest,
            distance(path[index - 1]!, path[index]!, box),
          );
        }
        if (nearest < stroke.reach + 1) {
          said.push(`${stroke.key} at ${nearest.toFixed(1)} of ${name}`);
        }
      }
    }
  }
  return [...new Set(said)];
};

describe("the lines of the whole home, clear of every word", () => {
  // The picture's width on a phone, and beside the side panel of a
  // desktop at 1100 and 1440 wide: both 844 there, so a wider one too.
  it.each([
    ["390", 390],
    ["1100", 844],
    ["1440", 844],
    ["a wide pane", 1184],
  ])("at %s", (_name, width) => {
    const connections = connectionsFromAnswer(answer, home, overview);
    const layout = layoutLook(
      home,
      connectionSizes(connections, home.noRoom),
      width,
      (area: DrawnArea) => area.devices.length > 0,
    );
    const picture = placeConnections(layout, connections, home.noRoom, {
      under: true,
    });

    const words: { name: string; box: Box }[] = [
      // A room's name and count: the tile's padding, a row 20 high.
      ...layout.tiles.map((tile) => ({
        name: `the name of ${tile.area.name}`,
        box: {
          x: tile.x + 12,
          y: tile.y + 11,
          width: tile.width - 24,
          height: 20,
        },
      })),
      // A floor's name and its count of devices: beside the house, right
      // aligned in the 104 pixels left of it, two lines of 12 pixels at 1.3;
      // over its rooms on a phone, one line.
      ...layout.rails.map((rail) => ({
        name: `the name of ${rail.floor.name}`,
        box: rail.above
          ? { x: rail.above.x, y: rail.y, width: rail.above.width, height: 16 }
          : { x: 0, y: rail.y - 15.6, width: 104, height: 31.2 },
      })),
      ...layout.emptyFloors.map((empty) => ({
        name: `the empty ${empty.floor.name}`,
        box: empty,
      })),
      ...(layout.looseHead
        ? [
            {
              name: "the words over the areas on no floor",
              box: layout.looseHead,
            },
          ]
        : []),
      // The box of nodes: its title, and each name with what it is, right
      // of its icon. Wider than drawn: the box's padding is left out.
      ...(picture.nodes
        ? [
            {
              name: "the title of the nodes",
              box: { ...picture.nodes.box, height: 20 },
            },
            ...picture.nodes.icons.map((placed) => ({
              name: `the name of ${placed.node.name}`,
              box: {
                x: picture.nodes!.box.x + 32,
                y: placed.y - placed.height / 2,
                width: picture.nodes!.box.width - 32,
                height: placed.height,
              },
            })),
          ]
        : []),
    ];

    expect(touching(words, picture.lines, picture.trunks)).toEqual([]);
  });
});

describe("the lines of a floor and a room, clear of every word", () => {
  it.each([
    ["floor", "floor_0"],
    ["room", "room_0_0"],
  ])("on a %s", (kind, id) => {
    const read =
      kind === "floor"
        ? recordedFloor(home, overview, links, id)!
        : recordedRoom(home, overview, links, id, "No room yet")!;
    const picture = layoutFloor(read, {});

    const words: { name: string; box: Box }[] = [
      // A room's name, over its slots: 14 in, 11 down, a row 28 high.
      ...picture.rooms.map((room) => ({
        name: `the name of ${room.area.name}`,
        box: {
          x: room.x + 14,
          y: room.y + 11,
          width: room.width - 28,
          height: 28,
        },
      })),
      // A device's name, under its icon: at most `NAME_WIDTH` wide, two
      // lines of 13 pixels at 1.25.
      ...picture.devices.map((placed) => ({
        name: `the name of ${placed.device.name}`,
        box: {
          x: placed.x - NAME_WIDTH / 2,
          y: placed.y + 29,
          width: NAME_WIDTH,
          height: 32.5,
        },
      })),
    ];

    expect(touching(words, picture.lines, [])).toEqual([]);
  });
});
