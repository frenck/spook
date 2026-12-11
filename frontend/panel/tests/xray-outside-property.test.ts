/**
 * Outside beside the house, over many made-up homes, through what each
 * lens gives the layout: what stands in the house beside the column is
 * never narrower than it reads, never stacked where it stood side by side
 * at full width, and never past the frame. The column itself is never cut
 * off, and every area is drawn once, beside the house or not. All of it
 * for a column of one area wide and of two. On a phone, an area outside is
 * as wide as it would be indoors.
 */
import { describe, expect, it } from "vitest";
import { readHome, minWidth, tileHeight, cornerHeight } from "../src/xray";
import type { DrawnArea, Layout, SayOf, Sizes } from "../src/xray";
import {
  COMPACT_WIDTH,
  FINE_WIDTH,
  LOOK_NARROWEST,
  layoutLook,
} from "../src/xray-look-layout";
import { usesSizes } from "../src/xray-uses-layout";
import { xrayOverview } from "./home-assistant";

const SQUARES: Sizes = { tile: tileHeight, corner: cornerHeight };

// The same homes every run: a small seeded random.
const random = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

interface Room {
  id: string;
  floor: string | null;
  outside: boolean;
  devices: number;
  /** Something wants a look in it, in Problems. */
  wantsALook: boolean;
  /** How many lines what it says takes, in What uses it. */
  lines: number;
}

const madeUpHome = (next: () => number) => {
  const between = (low: number, high: number) =>
    low + Math.floor(next() * (high - low + 1));
  const name = (index: number) =>
    `r${index}-${"x".repeat(next() < 0.3 ? between(25, 50) : between(2, 12))}`;
  const room = (floor: string | null, outside: boolean): Room => ({
    id: "",
    floor,
    outside,
    devices: between(0, 3),
    wantsALook: next() < 0.4,
    lines: between(0, 3),
  });

  const floors = Array.from(
    { length: between(0, 4) },
    (_, index) => `f${index}`,
  );
  const outsideFloors = floors.filter(() => next() < 0.15);
  const rooms: Room[] = [];
  // Often one room a storey: nothing side by side to keep, the narrowest
  // house beside the column.
  const oneRoomEach = next() < 0.4;
  for (const floor of floors) {
    for (let count = oneRoomEach ? 1 : between(0, 6); count > 0; count--) {
      rooms.push({
        ...room(floor, outsideFloors.includes(floor)),
        id: name(rooms.length),
      });
    }
  }
  for (let count = between(0, 3); count > 0; count--) {
    rooms.push({ ...room(null, false), id: name(rooms.length) });
  }
  // Up to eight more marked outside, on a floor or on none.
  for (let count = between(0, 8); count > 0; count--) {
    const floor =
      floors.length > 0 && next() < 0.5
        ? floors[between(0, floors.length - 1)]!
        : null;
    rooms.push({ ...room(floor, true), id: name(rooms.length) });
  }
  return { floors, outsideFloors, rooms };
};

const overviewOf = (
  floors: string[],
  outsideFloors: string[],
  rooms: Room[],
) => {
  const areas = rooms.map((room) => ({
    id: room.id,
    name: room.id,
    floor: room.floor,
    icon: null,
    outside: room.outside,
    outside_from: room.outside
      ? room.floor && outsideFloors.includes(room.floor)
        ? ("floor" as const)
        : ("area" as const)
      : null,
    devices: Array.from(
      { length: room.devices },
      (_, index) => `${room.id}-${index}`,
    ),
  }));
  const device = (id: string) => ({
    id,
    name: id,
    kind: "device" as const,
    integration: "zha",
    hub: null,
    part_of: null,
    same_as: [],
    state: "ok" as const,
    battery: null,
    domain: null,
    integration_name: null,
    battery_low: false,
    area_inherited: false,
    icon: null,
    twin_of: null,
  });
  const devices = [
    ...areas.flatMap((area) => area.devices.map(device)),
    device("stick"),
  ];
  return xrayOverview({
    floors: floors.map((id, index) => ({
      id,
      name: id,
      level: floors.length - index,
      icon: null,
      outside: outsideFloors.includes(id),
      areas: rooms.filter((room) => room.floor === id).map((room) => room.id),
    })),
    areas,
    devices,
    no_room: ["stick"],
    counts: {
      floors: floors.length,
      areas: areas.length,
      devices: devices.length,
      things: devices.length,
      entities: devices.length,
      hubs: 0,
      no_room: 1,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });
};

/**
 * How tall What uses it measured what each tile says: the lines of its
 * room, whatever the width. Until it is measured, it guesses two at most.
 */
class Measured extends Map<string, number> {
  readonly lines: ReadonlyMap<string, number>;

  constructor(rooms: readonly Room[]) {
    super();
    this.lines = new Map(rooms.map((room) => [room.id, room.lines]));
  }

  override get(key: string): number | undefined {
    const [area] = JSON.parse(key) as [string];
    return 15 * (this.lines.get(area) ?? 0);
  }
}

/** What a lens gives the layout of a home of these rooms. */
interface Lens {
  sizes: (rooms: readonly Room[]) => Sizes;
  sayOf: (rooms: readonly Room[]) => SayOf;
  wantsALook: (rooms: readonly Room[]) => (area: DrawnArea) => boolean;
}

// As Rooms, Energy and What uses it ask it: a room with things in it.
const hasDevices = () => (area: DrawnArea) => area.devices.length > 0;
// As Problems asks it: a room with something that wants a look in it.
const wantsALook = (rooms: readonly Room[]) => {
  const looked = new Set(
    rooms.filter((room) => room.wantsALook).map((room) => room.id),
  );
  return (area: DrawnArea) => looked.has(area.id);
};
const squares = () => SQUARES;
const saysNothing = () => () => undefined;
const uses = (rooms: readonly Room[]) => usesSizes(new Measured(rooms));
const saysLines = (rooms: readonly Room[]) => {
  const lines = new Map(rooms.map((room) => [room.id, room.lines]));
  return (area: DrawnArea) =>
    (lines.get(area.id) ?? 0) > 0 ? `${area.id} says something` : undefined;
};

const LENSES: [string, Lens][] = [
  [
    "squares, rooms with things",
    { sizes: squares, sayOf: saysNothing, wantsALook: hasDevices },
  ],
  [
    "squares, rooms that want a look",
    { sizes: squares, sayOf: saysNothing, wantsALook },
  ],
  [
    "What uses it, rooms with things",
    { sizes: uses, sayOf: saysLines, wantsALook: hasDevices },
  ],
  [
    "What uses it, rooms that want a look",
    { sizes: uses, sayOf: saysLines, wantsALook },
  ],
];

const look = (
  overview: ReturnType<typeof overviewOf>,
  rooms: readonly Room[],
  lens: Lens,
  frame: number,
  outsideUnder = false,
): Layout =>
  layoutLook(
    readHome(overview),
    lens.sizes(rooms),
    frame,
    lens.wantsALook(rooms),
    lens.sayOf(rooms),
    { outsideBeside: true, outsideUnder },
  );

// Rooms of one part of the house, its storey or Not on a floor, side by
// side somewhere: two of them on one row.
const sideBySide = (layout: Layout, ids: ReadonlySet<string>) => {
  const ys = layout.tiles
    .filter((tile) => ids.has(tile.area.id))
    .map((tile) => tile.y);
  return new Set(ys).size < ys.length;
};

describe.each(LENSES)(
  "Outside beside the house, over many homes: %s",
  (_, lens) => {
    it("keeps the house as it reads at full width, and the column whole", () => {
      const next = random(3059);
      let besideSeen = 0;
      let twoWideSeen = 0;

      for (let homeIndex = 0; homeIndex < 600; homeIndex++) {
        const { floors, outsideFloors, rooms } = madeUpHome(next);
        const overview = overviewOf(floors, outsideFloors, rooms);
        // The same house without what is outside: the house at full width.
        const inHouse = rooms.filter((room) => !room.outside);
        const inside = overviewOf(floors, [], inHouse);
        const groups = [
          ...new Set(inHouse.map((room) => room.floor ?? "loose")),
        ].map(
          (group) =>
            new Set(
              inHouse
                .filter((room) => (room.floor ?? "loose") === group)
                .map((room) => room.id),
            ),
        );
        const narrowest = lens.wantsALook(rooms);
        const everyArea = rooms.map((room) => room.id).sort();
        // The same home with nothing marked outside: every area indoors.
        const unmarked = rooms.map((room) => ({ ...room, outside: false }));
        const indoors = overviewOf(floors, [], unmarked);

        for (let frame = 320; frame <= 1920; frame += 20) {
          const layout = look(overview, rooms, lens, frame);
          const where = `home ${homeIndex} at frame ${frame}`;

          // Every area once, wherever it stands.
          expect(
            layout.tiles.map((tile) => tile.area.id).sort(),
            where,
          ).toEqual(everyArea);

          // On a phone, an area outside is as wide as it is indoors.
          if (frame < COMPACT_WIDTH) {
            const widthIndoors = new Map(
              look(indoors, unmarked, lens, frame).tiles.map((tile) => [
                tile.area.id,
                tile.width,
              ]),
            );
            for (const tile of layout.tiles.filter(
              (each) => each.area.outside,
            )) {
              expect(tile.width, `${tile.area.id}, ${where}`).toBe(
                widthIndoors.get(tile.area.id),
              );
            }
          }

          if (!layout.outside?.beside) {
            continue;
          }
          besideSeen++;
          const outsideXs = new Set(
            layout.tiles
              .filter((tile) => tile.area.outside)
              .map((tile) => tile.x),
          );
          twoWideSeen += outsideXs.size > 1 ? 1 : 0;
          // Two wide squeezes the house: never into a taller picture than
          // the same home with Outside under it.
          if (outsideXs.size > 1) {
            expect(layout.height, where).toBeLessThanOrEqual(
              look(overview, rooms, lens, frame, true).height,
            );
          }
          const full = look(inside, inHouse, lens, frame);

          expect(layout.width, where).toBeLessThanOrEqual(frame);
          // The column whole at rest: nothing of it past the picture, so
          // More to the right never points at it.
          for (const tile of layout.tiles.filter((each) => each.area.outside)) {
            expect(
              tile.x + tile.width,
              `${tile.area.id}, ${where}`,
            ).toBeLessThanOrEqual(layout.width);
          }
          for (const tile of layout.tiles.filter(
            (each) => !each.area.outside,
          )) {
            expect(
              tile.width,
              `${tile.area.id}, ${where}`,
            ).toBeGreaterThanOrEqual(
              Math.max(
                narrowest(tile.area) ? LOOK_NARROWEST : FINE_WIDTH,
                minWidth(tile.area),
              ),
            );
          }
          for (const group of groups) {
            if (sideBySide(full, group)) {
              expect(
                sideBySide(layout, group),
                `${[...group][0]}, ${where}`,
              ).toBe(true);
            }
          }
        }
      }

      // The sweep has to reach the column beside the house to prove anything.
      expect(besideSeen).toBeGreaterThan(100);
      // And the column two areas wide, where one is taller than the wall.
      expect(twoWideSeen).toBeGreaterThan(100);
      // Long names wrap, and every one of them is measured: a sweep of
      // homes this size takes longer than the default five seconds.
    }, 30_000);
  },
);
