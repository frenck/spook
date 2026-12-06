/** The Connections lens on one room: its lines, where they lead, and what is weak in it. */
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { readHome } from "../src/xray";
import { layoutFloor } from "../src/xray-connections-floor-layout";
import { recordedRoom } from "./connections-cases";
import { xrayOverview } from "./home-assistant";

const link = (
  from: string | null,
  to: string | null,
  overrides: Partial<XrayRealLink> = {},
): XrayRealLink => ({
  from,
  to,
  from_node: from ?? "node",
  to_node: to ?? "home",
  protocol: "zigbee",
  source: "zha",
  entry_id: "zha-entry",
  uses: true,
  known_from: "route_table",
  strength: "strong",
  value: 200,
  unit: "lqi",
  heard_by: "to",
  measured: { at: "2026-12-05T10:00:00Z", exact: true },
  to_home: false,
  sleeps: false,
  route_for: null,
  behind: [],
  ...overrides,
});

const device = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
  id,
  name: id,
  kind: "device",
  integration: "zha",
  hub: null,
  part_of: null,
  same_as: [],
  state: "ok",
  battery: null,
  domain: "light",
  integration_name: null,
  battery_low: false,
  area_inherited: false,
  twin_of: null,
  ...overrides,
});

/**
 * The hallway downstairs has a plug that passes others on, and a lamp
 * behind it. The coordinator is in the meter cupboard. Upstairs a landing
 * plug with a lamp behind it, a garden on no floor, and a sensor in no
 * room yet: all of them go home over the hallway plug.
 */
const house = () => {
  const overview = xrayOverview({
    floors: [
      {
        id: "up",
        name: "First floor",
        level: 1,
        icon: null,
        areas: ["landing"],
      },
      {
        id: "down",
        name: "Ground floor",
        level: 0,
        icon: null,
        areas: ["hallway", "meter"],
      },
    ],
    areas: [
      {
        id: "landing",
        name: "Landing",
        floor: "up",
        icon: null,
        devices: ["landing_plug", "lamp"],
      },
      {
        id: "hallway",
        name: "Hallway",
        floor: "down",
        icon: null,
        devices: ["hallway_plug", "hallway_lamp"],
      },
      {
        id: "meter",
        name: "Meter cupboard",
        floor: "down",
        icon: null,
        devices: ["coordinator"],
      },
      {
        id: "garden",
        name: "Garden",
        floor: null,
        icon: null,
        devices: ["garden_sensor"],
      },
    ],
    no_room: ["stray"],
    devices: [
      device("coordinator", { name: "Coordinator", kind: "hub" }),
      device("hallway_plug", { name: "Hallway plug" }),
      device("hallway_lamp", { name: "Hallway lamp" }),
      device("landing_plug", { name: "Landing plug" }),
      device("lamp", { name: "Lamp" }),
      device("garden_sensor", { name: "Garden sensor" }),
      device("stray", { name: "Stray sensor" }),
    ],
  });
  return { overview, home: readHome(overview) };
};

const answer = (
  links: XrayRealLink[],
  more: Partial<XrayLinks> = {},
  listenOnly: string[] = [],
): XrayLinks => ({
  links,
  signals: [],
  sources: [
    {
      protocol: "zigbee",
      integration: "zha",
      entry_id: "zha-entry",
      title: "Zigbee",
      problem: null,
      listen_only: listenOnly,
    },
    {
      protocol: "bluetooth",
      integration: "bluetooth",
      entry_id: "bt",
      title: "Bluetooth",
      problem: null,
      listen_only: [],
    },
  ],
  ...more,
});

const LINKS = [
  link("hallway_plug", "coordinator", {
    to_home: true,
    behind: [
      "hallway_plug",
      "hallway_lamp",
      "landing_plug",
      "lamp",
      "garden_sensor",
      "stray",
    ],
  }),
  link("hallway_lamp", "hallway_plug", { behind: ["hallway_lamp"] }),
  link("landing_plug", "hallway_plug", { behind: ["landing_plug", "lamp"] }),
  link("lamp", "landing_plug", { behind: ["lamp"] }),
  link("garden_sensor", "hallway_plug", { behind: ["garden_sensor"] }),
  link("stray", "hallway_plug", { behind: ["stray"] }),
];

const read = (
  areaId = "hallway",
  found: XrayLinks = answer(LINKS),
): ReturnType<typeof recordedRoom> => {
  const { overview, home } = house();
  return recordedRoom(home, overview, found, areaId, "No room yet");
};

describe("drawing one room", () => {
  it("knows no room that is gone", () => {
    expect(read("attic")).toBeUndefined();
  });

  it("lays out like a floor: every card and every line drawn", () => {
    const room = read()!;
    const picture = layoutFloor(room);
    expect(picture.rooms.map((placed) => placed.area.id)).toEqual(
      room.rooms.map((each) => each.area.id),
    );
    expect(picture.lines).toHaveLength(room.lines.length);
    expect(picture.above).toBeUndefined();
    expect(picture.below).toBeUndefined();
    expect(picture.loose).toBeUndefined();
  });
});

/** The corners of a drawn line, from its path. */
const cornersOf = (d: string): [number, number][] => {
  const numbers = d.match(/-?\d+(\.\d+)?/g)!.map(Number);
  const corners: [number, number][] = [];
  for (let index = 0; index < numbers.length; index += 2) {
    corners.push([numbers[index]!, numbers[index + 1]!]);
  }
  return corners;
};

describe("one room's picture", () => {
  it("puts the count of a line to another room at its far end, under the cards", () => {
    const picture = layoutFloor(read()!);
    const bottom = Math.max(
      ...picture.rooms.map((room) => room.y + room.height),
    );
    const landing = picture.devices.find(
      (placed) => placed.device.id === "landing_plug",
    )!;
    // The landing is two cards away: its line runs under the cards.
    const trunk = picture.lines.find(
      (placed) =>
        placed.line.from.kind === "device" &&
        placed.line.from.id === "landing_plug",
    )!;

    expect(trunk.counted).toBe(true);
    // Not on the channel where every line to elsewhere runs: on its own
    // way down from the landing plug, between the cards and the channel.
    expect(trunk.middle[1]).toBeGreaterThan(bottom);
    expect(Math.abs(trunk.middle[0] - landing.x)).toBeLessThanOrEqual(60);
  });

  it("is as tall as its lowest line, the channel under the cards too", () => {
    const picture = layoutFloor(read()!);
    const lowest = Math.max(
      ...picture.lines.flatMap((placed) =>
        cornersOf(placed.d).map(([, y]) => y),
      ),
    );

    expect(picture.nodes).toEqual([]);
    expect(picture.height).toBeGreaterThanOrEqual(lowest);
  });

  it("keeps every line clear of a card's border", () => {
    const picture = layoutFloor(read()!);
    for (const placed of picture.lines) {
      const corners = cornersOf(placed.d);
      corners.slice(1).forEach(([x, y], index) => {
        const [fromX, fromY] = corners[index]!;
        if (Math.abs(fromX - x) > 0.5) {
          return;
        }
        for (const room of picture.rooms) {
          const alongside =
            Math.max(fromY, y) > room.y &&
            Math.min(fromY, y) < room.y + room.height;
          if (!alongside) {
            continue;
          }
          for (const border of [room.x, room.x + room.width]) {
            expect(Math.abs(x - border)).toBeGreaterThanOrEqual(12);
          }
        }
      });
    }
  });

  it("ends a hop inside the room on the device it goes through, not on the way out", () => {
    const picture = layoutFloor(read()!);
    const plug = picture.devices.find(
      (placed) => placed.device.id === "hallway_plug",
    )!;
    const hallway = picture.rooms[0]!;
    const hop = picture.lines.find(
      (placed) =>
        placed.line.from.kind === "device" &&
        placed.line.from.id === "hallway_lamp",
    )!;
    const corners = cornersOf(hop.d);

    // In by the side towards the middle of the room: the way out of the
    // room leaves by the other.
    expect(corners[corners.length - 1]![0]).toBeLessThan(plug.x);
    for (const [x] of corners) {
      expect(x).toBeGreaterThan(hallway.x);
      expect(x).toBeLessThan(hallway.x + hallway.width);
    }
  });
});
