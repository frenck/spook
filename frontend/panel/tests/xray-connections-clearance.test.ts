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
import { characterWidth, textLines } from "../src/text-lines";
import { countWidth, nameHeight, readHome, type DrawnArea } from "../src/xray";
import {
  connectionsFromAnswer,
  floorFromAnswer,
  roomFromAnswer,
} from "../src/xray-connections-answer";
import {
  EMPHASIS,
  EMPHASIS_HALO,
  TUBE,
  widthOf,
  type DrawnLine,
  type DrawnTrunk,
  type LineLook,
} from "../src/xray-connections-drawing";
import type { Crossing, FloorConnections } from "../src/xray-connections-floor";
import {
  layoutFloor,
  NAME_WIDTH,
  type FloorPicture,
} from "../src/xray-connections-floor-layout";
import {
  connectionSizes,
  placeConnections,
  rowGapFor,
} from "../src/xray-connections-layout";
import { layoutLook } from "../src/xray-look-layout";
import type { RoomConnections } from "../src/xray-connections-room";
import {
  loadCases,
  recordedAnswer,
  recordedFloor,
  recordedRoom,
} from "./connections-cases";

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

/**
 * Rooms of the big home with names too long for one line: with spaces,
 * one long word, and Japanese. They wrap, on a tile and on a floor.
 */
const LONG_NAMES: Record<string, string> = {
  room_0_0:
    "Living room with the big sofa, the piano and the door to the garden",
  room_0_1: "Wohnzimmerbewegungsmelderschranktreppenhausgartentür",
  room_0_2: "東京の大きな玄関と階段と台所と居間と書斎",
  room_1_0: "THE BIG HALLWAY WITH THE STAIRS, THE COATS AND THE MAIL",
};
const renamed = structuredClone(overview);
for (const area of renamed.areas) {
  area.name = LONG_NAMES[area.id] ?? area.name;
}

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
  others: { key: string; d: string; reach: number }[] = [],
): string[] => {
  const strokes = [
    ...others,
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

/** Every box of words of the whole home, where the page puts it. */
const wordsOfHome = (
  layout: ReturnType<typeof layoutLook>,
  picture: ReturnType<typeof placeConnections>,
): { name: string; box: Box }[] => [
  // A room's name and count: the tile's padding, a row 20 high for each
  // line its name wraps to.
  ...layout.tiles.map((tile) => ({
    name: `the name of ${tile.area.name}`,
    box: {
      x: tile.x + 12,
      y: tile.y + 11,
      width: tile.width - 24,
      height: nameHeight(
        tile.area,
        tile.width,
        countWidth(tile.area.devices.length),
      ),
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
  // No room yet: its name and count, in its padding, a row 20 high;
  // at its foot what to do, a line of 12 pixels at 1.5.
  ...(picture.corner
    ? [
        {
          name: "the name of No room yet",
          box: {
            x: picture.corner.x + 12,
            y: picture.corner.y + 11,
            width: picture.corner.width - 24,
            height: 20,
          },
        },
        {
          name: "the foot of No room yet",
          box: {
            x: picture.corner.x + 12,
            y: picture.corner.y + picture.corner.height - 12 - 18,
            width: picture.corner.width - 24,
            height: 18,
          },
        },
      ]
    : []),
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

/** The whole home as the page lays it out, at this width. */
const drawHome = (
  drawn: ReturnType<typeof readHome>,
  from: typeof overview,
  width: number,
) => {
  const connections = connectionsFromAnswer(answer, drawn, from);
  const layout = layoutLook(
    drawn,
    connectionSizes(connections, drawn.noRoom),
    width,
    (area: DrawnArea) => area.devices.length > 0,
  );
  const picture = placeConnections(layout, connections, drawn.noRoom, {
    under: true,
  });
  return { layout, picture, connections };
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
    const { layout, picture } = drawHome(home, overview, width);

    expect(
      touching(wordsOfHome(layout, picture), picture.lines, picture.trunks),
    ).toEqual([]);
  });

  // Names that wrap: their tiles taller, their icons and lines under them.
  it.each([
    ["390", 390],
    ["1100", 844],
    ["a wide pane", 1184],
  ])("with long room names, at %s", (_name, width) => {
    const { layout, picture } = drawHome(readHome(renamed), renamed, width);
    const wrapped = layout.tiles.filter(
      (tile) =>
        nameHeight(
          tile.area,
          tile.width,
          countWidth(tile.area.devices.length),
        ) > 20,
    );

    expect(wrapped.length).toBeGreaterThan(0);
    expect(
      touching(wordsOfHome(layout, picture), picture.lines, picture.trunks),
    ).toEqual([]);
  });

  // The big home has no device in no room yet: here a room of it, with a
  // device on most networks, has none. Its lines leave the corner sideways,
  // each in its network's lane, and every lane is wide. Left of everything,
  // and beside an area on no floor.
  it.each([
    ["leftmost", "390", 390],
    ["leftmost", "1100", 844],
    ["leftmost", "a wide pane", 1184],
    ["beside an area on no floor", "1100", 844],
    ["beside an area on no floor", "a wide pane", 1184],
  ])("with No room yet full of networks, %s, at %s", (where, _name, width) => {
    const moved = structuredClone(overview);
    const room = moved.areas.find((area) => area.id === "room_0_0")!;
    moved.no_room = [...room.devices];
    room.devices = [];
    if (where !== "leftmost") {
      // Off its floor, as Home Assistant has it: on no floor's list either.
      const off = moved.areas.find((area) => area.id === "room_0_1")!;
      const floor = moved.floors.find((each) => each.id === off.floor)!;
      floor.areas = floor.areas.filter((id) => id !== off.id);
      off.floor = null;
    }
    const { layout, picture, connections } = drawHome(
      readHome(moved),
      moved,
      width,
    );
    const corner = picture.corner!;
    const leftmost = Math.min(...layout.tiles.map((tile) => tile.x));
    // Beside a room its lines leave sideways, every lane in the gap
    // between: a row's gap wide.
    const besideIt = layout.tiles.filter(
      (tile) =>
        tile.x + tile.width <= corner.x &&
        tile.y < corner.y + corner.height &&
        corner.y < tile.y + tile.height,
    );

    expect(corner.x > leftmost).toBe(where !== "leftmost");
    expect(besideIt.length > 0).toBe(where !== "leftmost");
    for (const tile of besideIt) {
      expect(corner.x - (tile.x + tile.width)).toBeGreaterThanOrEqual(
        rowGapFor(connections.lines),
      );
    }
    expect(
      touching(wordsOfHome(layout, picture), picture.lines, picture.trunks),
    ).toEqual([]);
  });
});

/** About as wide as words take at a size: Inter's letters, on average. */
const wordsWide = (words: string, size: number) => words.length * size * 0.52;

/**
 * Every box of words of a floor's or a room's picture, where the page puts
 * it at the floor's fit: the rooms and devices, Home Assistant, the strips
 * of the floors above and below, what has no floor, and each node.
 */
const wordsOfFloor = (
  read: FloorConnections | RoomConnections,
  picture: FloorPicture,
): { name: string; box: Box }[] => {
  const crossingWords = (crossing: Crossing) =>
    [
      ...crossing.names,
      crossing.devices === 0
        ? "Ways home from this floor go on there."
        : `Devices whose way home crosses this floor: ${crossing.devices}.`,
      ...crossing.through.map(
        (entry) => `Through ${entry.name}: ${entry.count}.`,
      ),
    ].join(" ");
  // A strip's words: 16 in, after a 30 wide arrow, wrapped to the picture
  // less 16 on both sides, 12 under its top and over its bottom.
  const strip = (name: string, box: Box | undefined, crossing?: Crossing) => {
    if (!box || !crossing) {
      return [];
    }
    const room = box.width - 2 * 16;
    return [
      {
        name: `the words of ${name}`,
        box: {
          x: box.x + 16,
          y: box.y + 12,
          width: Math.min(room, 30 + wordsWide(crossingWords(crossing), 16)),
          height: box.height - 24,
        },
      },
    ];
  };
  return [
    // A room's name, over its slots: 14 in, 11 down, a row 28 high, and
    // 20 more for each line it wraps to. At 15 pixels, beside an icon of
    // 18, a gap of 8 on both sides, and its count or an arrow of 18.
    ...picture.rooms.map((room) => ({
      name: `the name of ${room.area.name}`,
      box: {
        x: room.x + 14,
        y: room.y + 11,
        width: room.width - 28,
        height:
          28 +
          20 *
            (textLines(
              room.area.name,
              15,
              room.width -
                28 -
                18 -
                2 * 8 -
                Math.max(
                  18,
                  String(room.count).length * characterWidth("0", 15),
                ),
            ) -
              1),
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
    // Home Assistant's name, 10 under its icon of 54, one line of 13: 80
    // wide, as the page draws it.
    ...(picture.home
      ? [
          {
            name: "the name of Home Assistant",
            box: {
              x: picture.home.x - 40,
              y: picture.home.y + 37,
              width: 80,
              height: 17,
            },
          },
        ]
      : []),
    ...strip("the floors above", picture.above, read.above),
    ...strip("the floors below", picture.below, read.below),
    // What has no floor, and No room yet: inside its band, 16 in and 12
    // from its top and bottom. Its lines end on its edge.
    ...(picture.loose
      ? [
          {
            name: "the words of Not on a floor",
            box: {
              x: picture.loose.x + 16,
              y: picture.loose.y + 12,
              width: picture.loose.width - 32,
              height: picture.loose.height - 24,
            },
          },
        ]
      : []),
    // A node's words, right of its icon, where its lines end.
    ...picture.nodes.map((placed) => ({
      name: `the words of ${placed.node.name}`,
      box: {
        x: placed.x + 12 + 46 + 12,
        y: placed.y + 12,
        width: placed.width - 12 - 46 - 12 - 16,
        height: placed.height - 24,
      },
    })),
  ];
};

/** The ways from Home Assistant: 2.4 wide, never picked. */
const homeStrokes = (picture: FloorPicture) =>
  picture.homeLines.map((d, index) => ({
    key: `the way to Home Assistant ${index}`,
    d,
    reach: 2.4 / 2,
  }));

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

    expect(
      touching(
        wordsOfFloor(read, picture),
        picture.lines,
        [],
        homeStrokes(picture),
      ),
    ).toEqual([]);
  });

  // Names that wrap: the room taller, what is in it and its lines under
  // them. The backend answers by id: asked with the names it was recorded
  // with.
  it.each([
    ["floor", "floor_0"],
    ["room", "room_0_0"],
  ])("with long room names, on a %s", (kind, id) => {
    const asked = recordedAnswer(
      overview,
      links,
      kind === "floor" ? { kind: "floor", id } : { kind: "area", id },
    )!;
    const drawn = readHome(renamed);
    const read =
      kind === "floor"
        ? floorFromAnswer(asked, drawn, renamed, id)!
        : roomFromAnswer(asked, drawn, renamed, id, "No room yet")!;
    const picture = layoutFloor(read, {});
    const plain = wordsOfFloor(read, picture).filter(({ name }) =>
      Object.values(LONG_NAMES).some((long) => name === `the name of ${long}`),
    );

    expect(plain.some(({ box }) => box.height > 28)).toBe(true);
    expect(
      touching(
        wordsOfFloor(read, picture),
        picture.lines,
        [],
        homeStrokes(picture),
      ),
    ).toEqual([]);
  });
});
