/** The Connections lens on one room: its lines, where they lead, and what is weak in it. */
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type { XrayLinks, XraySignal } from "@spook/shared/websocket/xray-links";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { readHome } from "../src/xray";
import { readConnections } from "../src/xray-connections";
import { layoutFloor } from "../src/xray-connections-floor-layout";
import { NO_ROOM, readRoom } from "../src/xray-connections-room";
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

const signal = (
  device: string,
  overrides: Partial<XraySignal> = {},
): XraySignal => ({
  device,
  node: device,
  protocol: "zigbee",
  source: "zha",
  entry_id: "zha-entry",
  strength: "strong",
  value: 120,
  unit: "lqi",
  rssi: null,
  measured: { at: "2026-12-05T10:00:00Z", exact: true },
  status: null,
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
): ReturnType<typeof readRoom> => {
  const { overview, home } = house();
  return readRoom(
    home,
    overview,
    found,
    readConnections(home, overview, found),
    areaId,
    "No room yet",
  );
};

const ends = (line: { from: unknown; to: unknown }) => [line.from, line.to];

describe("one room", () => {
  it("draws every hop with an end in it, and counts who leans on it", () => {
    const room = read()!;
    // The lamp's own hop is upstairs: no end here, no line.
    expect(room.lines).toHaveLength(5);
    const trunk = room.lines.find(
      (line) => line.from.kind === "device" && line.from.id === "hallway_plug",
    )!;
    expect(trunk.to).toEqual({ kind: "device", id: "coordinator" });
    expect(trunk.behind).toHaveLength(6);
    expect(room.busiest?.key).toBe(trunk.key);
    expect(room.own).toEqual(new Set(["hallway_plug", "hallway_lamp"]));
    expect(room.floor.devices).toBe(2);
  });

  it("draws the room first, its way home next, then only the far ends, in the order of the home", () => {
    const room = read()!;
    expect(room.rooms.map((each) => each.area.id)).toEqual([
      "hallway",
      "meter",
      "landing",
      "garden",
      NO_ROOM,
    ]);
    // All of this room, and of another room only who a line reaches.
    expect(room.rooms[0]!.devices.map((each) => each.id).sort()).toEqual([
      "hallway_lamp",
      "hallway_plug",
    ]);
    expect(room.rooms[2]!.devices.map((each) => each.id)).toEqual([
      "landing_plug",
    ]);
    expect(room.rooms[4]!.area.name).toBe("No room yet");
    expect(room.rooms[4]!.devices.map((each) => each.id)).toEqual(["stray"]);
    expect(room.others.get("landing")?.floor?.id).toBe("up");
    expect(room.others.get("garden")?.floor).toBeUndefined();
    expect(room.others.has("hallway")).toBe(false);
  });

  it("says what leaves and what comes in, by where it leads, most leaning first", () => {
    const room = read()!;
    expect(room.leaves.map(ends)).toEqual([
      [
        { kind: "device", id: "hallway_plug" },
        { kind: "away", id: "coordinator", place: "meter" },
      ],
    ]);
    expect(room.comesIn.map(ends)).toEqual([
      [
        { kind: "away", id: "landing_plug", place: "landing" },
        { kind: "device", id: "hallway_plug" },
      ],
      [
        { kind: "away", id: "garden_sensor", place: "garden" },
        { kind: "device", id: "hallway_plug" },
      ],
      [
        { kind: "away", id: "stray", place: NO_ROOM },
        { kind: "device", id: "hallway_plug" },
      ],
    ]);
  });

  it("finds where a network reaches Home Assistant at a line's far end", () => {
    expect(read()!.homeEnds).toEqual(["coordinator"]);
  });

  it("finds where a network reaches Home Assistant in the room itself", () => {
    const room = read("meter")!;
    expect(room.homeEnds).toEqual(["coordinator"]);
    expect(room.comesIn).toHaveLength(1);
    expect(room.leaves).toEqual([]);
  });

  it("reads a room on no floor, its way out to a room on one", () => {
    const room = read("garden")!;
    expect(room.roomFloor).toBeUndefined();
    expect(room.leaves.map(ends)).toEqual([
      [
        { kind: "device", id: "garden_sensor" },
        { kind: "away", id: "hallway_plug", place: "hallway" },
      ],
    ]);
    expect(room.rooms.map((each) => each.area.id)).toEqual([
      "garden",
      "hallway",
    ]);
  });

  it("puts a node without a device at the end of its line, and says it leaves", () => {
    const room = read(
      "hallway",
      answer([
        link("hallway_plug", null, {
          protocol: "thread",
          entry_id: "thread-entry",
          to_node: "router-1",
          to_name: "Living-Room",
          to_home: true,
          behind: ["hallway_plug"],
        }),
      ]),
    )!;
    expect(room.nodes).toEqual([
      expect.objectContaining({ name: "Living-Room", home: true }),
    ]);
    expect(room.leaves[0]?.to).toEqual(
      expect.objectContaining({ kind: "node", name: "Living-Room" }),
    );
    // A node is no room: no card for it among the rooms.
    expect(room.rooms.map((each) => each.area.id)).toEqual(["hallway"]);
  });

  it("draws no line for a hop a device only tried", () => {
    const room = read(
      "hallway",
      answer([link("hallway_lamp", "coordinator", { uses: false })]),
    )!;
    expect(room.lines).toEqual([]);
    expect(room.rooms).toHaveLength(1);
  });

  it("takes hearing over Bluetooth for no way to another room", () => {
    const bluetooth = { protocol: "bluetooth", entry_id: "bt", source: "bt" };
    const room = read(
      "hallway",
      answer([
        link("garden_sensor", "hallway_plug", bluetooth),
        link("hallway_lamp", "hallway_plug", bluetooth),
      ]),
    )!;
    // Heard in the room: drawn. Heard from elsewhere: no way there.
    expect(room.lines.map(ends)).toEqual([
      [
        { kind: "device", id: "hallway_lamp" },
        { kind: "device", id: "hallway_plug" },
      ],
    ]);
    expect(room.leaves).toEqual([]);
    expect(room.comesIn).toEqual([]);
    expect(room.rooms).toHaveLength(1);
    expect(room.noTrunks).toBe(true);
  });

  it("makes a line as old as its oldest reading, and of unknown age when one does not say", () => {
    const twice = (second: XrayRealLink["measured"]) =>
      read(
        "hallway",
        answer([
          link("hallway_plug", "coordinator", {
            measured: { at: "2026-12-05T10:00:00Z", exact: true },
          }),
          link("hallway_plug", "coordinator", { measured: second }),
        ]),
      )!.leaves[0]!.measured;

    expect(twice({ at: "2026-12-05T08:00:00Z", exact: false })).toEqual({
      at: "2026-12-05T08:00:00Z",
      exact: false,
    });
    expect(twice({ at: null, exact: false }).at).toBeNull();
  });

  it("keeps the weakest strength of every route over a line", () => {
    const room = read(
      "hallway",
      answer([
        link("hallway_plug", "coordinator"),
        link("hallway_plug", "coordinator", { strength: "weak" }),
      ]),
    )!;
    expect(room.leaves[0]!.strength).toBe("weak");
  });

  it("cuts the words beside it to this room: weak without a line, and listening only", () => {
    // A network that tells how well, not which way, like Zigbee2MQTT.
    const room = read(
      "hallway",
      answer(
        [],
        {
          signals: [
            signal("hallway_lamp", { strength: "weak" }),
            signal("garden_sensor", { strength: "weak" }),
          ],
        },
        ["hallway_lamp", "garden_sensor"],
      ),
    )!;
    expect([...room.connections.devices.keys()].sort()).toEqual([
      "hallway_lamp",
      "hallway_plug",
    ]);
    expect(
      room.connections.weak
        .filter((way) => way.kind === "signal")
        .map((way) => way.device.id),
    ).toEqual(["hallway_lamp"]);
    expect(room.connections.listenOnly).toEqual(["hallway_lamp"]);
  });

  it("gives a network the age of only the sources with a device in the room", () => {
    // The Zigbee mesh read two hours ago, a Hue Bridge just now: a room of
    // Hue lamps only is as old as the bridge.
    const found = answer(
      [
        link("hallway_plug", "coordinator", {
          measured: { at: "2026-12-05T10:00:00Z", exact: true },
        }),
      ],
      {
        signals: [
          signal("garden_sensor", {
            source: "hue",
            entry_id: "hue-entry",
            strength: null,
            value: null,
            status: "reached",
            measured: { at: "2026-12-05T12:00:00Z", exact: true },
          }),
        ],
      },
    );
    found.sources.push({
      protocol: "zigbee",
      integration: "hue",
      entry_id: "hue-entry",
      title: "Hue",
      problem: null,
      listen_only: [],
    });
    const ageOf = (areaId: string) =>
      read(areaId, found)!.connections.protocols.find(
        (summary) => summary.protocol === "zigbee",
      )?.measured?.at;

    expect(ageOf("garden")).toBe("2026-12-05T12:00:00Z");
    expect(ageOf("hallway")).toBe("2026-12-05T10:00:00Z");
  });

  it("puts the room this one leans on most next to it, before a lighter way out", () => {
    // The lamp also has a way upstairs, for itself alone: the meter
    // cupboard carries six, so it comes first, though the landing is
    // higher up in the home.
    const room = read(
      "hallway",
      answer([
        ...LINKS,
        link("hallway_lamp", "landing_plug", { behind: ["hallway_lamp"] }),
      ]),
    )!;

    expect(room.rooms.map((each) => each.area.id).slice(0, 3)).toEqual([
      "hallway",
      "meter",
      "landing",
    ]);
  });

  it("counts each device once, however many lines out it lies behind", () => {
    // Two lines to the landing, the same two devices behind both: two. The
    // way to the meter cupboard carries three.
    const room = read(
      "hallway",
      answer([
        link("hallway_plug", "landing_plug", {
          behind: ["hallway_plug", "hallway_lamp"],
        }),
        link("hallway_lamp", "landing_plug", {
          behind: ["hallway_plug", "hallway_lamp"],
        }),
        link("hallway_plug", "coordinator", {
          to_home: true,
          behind: ["hallway_plug", "hallway_lamp", "stray"],
        }),
      ]),
    )!;

    expect(room.rooms.map((each) => each.area.id).slice(0, 3)).toEqual([
      "hallway",
      "meter",
      "landing",
    ]);
  });

  it("keeps the home's order between ways out that carry as many", () => {
    const room = read(
      "hallway",
      answer([
        ...LINKS.slice(1),
        link("hallway_plug", "coordinator", {
          to_home: true,
          behind: ["hallway_plug"],
        }),
        link("hallway_lamp", "landing_plug", { behind: ["hallway_lamp"] }),
      ]),
    )!;

    expect(room.rooms.map((each) => each.area.id).slice(0, 3)).toEqual([
      "hallway",
      "landing",
      "meter",
    ]);
  });

  it("puts no room yet next to this room when its way home goes there", () => {
    // The coordinator in no room yet: the hallway's way home, so its card
    // comes before the rooms that only come in.
    const { overview } = house();
    overview.areas.find((area) => area.id === "meter")!.devices = [];
    overview.no_room.push("coordinator");
    const home = readHome(overview);
    const found = answer(LINKS);
    const room = readRoom(
      home,
      overview,
      found,
      readConnections(home, overview, found),
      "hallway",
      "No room yet",
    )!;

    expect(room.rooms.map((each) => each.area.id)).toEqual([
      "hallway",
      NO_ROOM,
      "landing",
      "garden",
    ]);
  });

  it("keeps a room someone called No room apart from no room yet", () => {
    // Home Assistant makes "no_room" of a room by that name.
    const { overview } = house();
    overview.areas.find((area) => area.id === "meter")!.id = "no_room";
    overview.floors
      .find((floor) => floor.id === "down")!
      .areas.splice(1, 1, "no_room");
    const home = readHome(overview);
    const found = answer(LINKS);
    const room = readRoom(
      home,
      overview,
      found,
      readConnections(home, overview, found),
      "hallway",
      "No room yet",
    )!;

    const cards = room.rooms.map((each) => each.area.id);
    expect(new Set(cards).size).toBe(cards.length);
    expect(cards).toContain("no_room");
    expect(cards).toContain(NO_ROOM);
    expect(room.leaves[0]!.to).toEqual({
      kind: "away",
      id: "coordinator",
      place: "no_room",
    });
  });

  it("says no age for a network none of whose readings touch the room", () => {
    // The mesh read the hallway, a Hue Bridge the garden: nothing read
    // the landing, so neither time is the landing's.
    const found = answer([link("hallway_plug", "coordinator")], {
      signals: [
        signal("garden_sensor", {
          source: "hue",
          entry_id: "hue-entry",
          strength: null,
          value: null,
          status: "reached",
          measured: { at: "2026-12-05T12:00:00Z", exact: true },
        }),
      ],
    });
    const zigbee = read("landing", found)!.connections.protocols.find(
      (summary) => summary.protocol === "zigbee",
    );

    expect(zigbee).toBeDefined();
    expect(zigbee!.measured).toBeUndefined();
  });

  it("gives a part the age of the radio it talks over, in another room", () => {
    // A socket on the landing that is part of the hallway plug: its way in
    // is the plug's, read with the mesh.
    const { overview } = house();
    overview.devices.push(
      device("socket", { name: "Landing socket", part_of: "hallway_plug" }),
    );
    overview.areas.find((area) => area.id === "landing")!.devices = ["socket"];
    const home = readHome(overview);
    const found = answer([
      link("hallway_plug", "coordinator", {
        measured: { at: "2026-12-05T10:00:00Z", exact: true },
      }),
    ]);
    const room = readRoom(
      home,
      overview,
      found,
      readConnections(home, overview, found),
      "landing",
      "No room yet",
    )!;
    const zigbee = room.connections.protocols.find(
      (summary) => summary.protocol === "zigbee",
    );

    expect(room.connections.devices.get("socket")?.radio).toBe("hallway_plug");
    expect(zigbee?.measured?.at).toBe("2026-12-05T10:00:00Z");
  });

  it("finds no busiest in a hop from elsewhere that carries only its own start", () => {
    const room = read(
      "meter",
      answer([
        link("hallway_plug", "coordinator", {
          to_home: true,
          behind: ["hallway_plug"],
        }),
      ]),
    )!;

    expect(room.comesIn).toHaveLength(1);
    expect(room.busiest).toBeUndefined();
  });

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
