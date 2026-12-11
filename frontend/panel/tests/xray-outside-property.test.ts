/**
 * Outside beside the house, over many made-up homes: what stands in the
 * house beside the column is never narrower than it reads, never stacked
 * where it stood side by side at full width, and never past the frame.
 */
import { describe, expect, it } from "vitest";
import { readHome, minWidth, tileHeight, cornerHeight } from "../src/xray";
import type { DrawnArea, Layout, Sizes } from "../src/xray";
import {
  FINE_WIDTH,
  LOOK_NARROWEST,
  layoutLook,
} from "../src/xray-look-layout";
import { xrayOverview } from "./home-assistant";

const SQUARES: Sizes = { tile: tileHeight, corner: cornerHeight };
const hasDevices = (area: DrawnArea) => area.devices.length > 0;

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
}

const madeUpHome = (next: () => number) => {
  const between = (low: number, high: number) =>
    low + Math.floor(next() * (high - low + 1));
  const name = (index: number) =>
    `r${index}-${"x".repeat(next() < 0.3 ? between(25, 50) : between(2, 12))}`;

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
        id: name(rooms.length),
        floor,
        outside: outsideFloors.includes(floor),
        devices: between(0, 3),
      });
    }
  }
  for (let count = between(0, 3); count > 0; count--) {
    rooms.push({
      id: name(rooms.length),
      floor: null,
      outside: false,
      devices: between(0, 3),
    });
  }
  // Up to eight more marked outside, on a floor or on none.
  for (let count = between(0, 8); count > 0; count--) {
    rooms.push({
      id: name(rooms.length),
      floor:
        floors.length > 0 && next() < 0.5
          ? floors[between(0, floors.length - 1)]!
          : null,
      outside: true,
      devices: between(0, 3),
    });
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

const look = (overview: ReturnType<typeof overviewOf>, frame: number): Layout =>
  layoutLook(readHome(overview), SQUARES, frame, hasDevices, () => undefined, {
    outsideBeside: true,
  });

// Rooms of one part of the house, its storey or Not on a floor, side by
// side somewhere: two of them on one row.
const sideBySide = (layout: Layout, ids: ReadonlySet<string>) => {
  const ys = layout.tiles
    .filter((tile) => ids.has(tile.area.id))
    .map((tile) => tile.y);
  return new Set(ys).size < ys.length;
};

describe("Outside beside the house, over many homes", () => {
  it("keeps the house as it reads at full width", () => {
    const next = random(3059);
    let besideSeen = 0;

    for (let homeIndex = 0; homeIndex < 600; homeIndex++) {
      const { floors, outsideFloors, rooms } = madeUpHome(next);
      const overview = overviewOf(floors, outsideFloors, rooms);
      // The same house without what is outside: the house at full width.
      const inside = overviewOf(
        floors,
        [],
        rooms.filter((room) => !room.outside),
      );
      const inHouse = rooms.filter((room) => !room.outside);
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

      for (let frame = 320; frame <= 1920; frame += 20) {
        const layout = look(overview, frame);
        if (!layout.outside?.beside) {
          continue;
        }
        besideSeen++;
        const where = `home ${homeIndex} at frame ${frame}`;
        const full = look(inside, frame);

        expect(layout.width, where).toBeLessThanOrEqual(frame);
        for (const tile of layout.tiles.filter((each) => !each.area.outside)) {
          expect(
            tile.width,
            `${tile.area.id}, ${where}`,
          ).toBeGreaterThanOrEqual(
            Math.max(
              hasDevices(tile.area) ? LOOK_NARROWEST : FINE_WIDTH,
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
  });
});
