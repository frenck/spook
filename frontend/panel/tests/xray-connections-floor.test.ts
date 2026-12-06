/** The Connections lens on one floor: its lines, what leans on them, and what comes in. */
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { readHome } from "../src/xray";
import { readConnections } from "../src/xray-connections";
import { readFloor } from "../src/xray-connections-floor";
import { FLOOR_ICON, layoutFloor } from "../src/xray-connections-floor-layout";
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
 * Downstairs a coordinator and a hallway plug that passes others on.
 * Upstairs a landing plug behind the hallway plug, and a lamp behind that.
 * A garden on no floor with a sensor behind the hallway plug too.
 */
const house = (extra: XrayDevice[] = []) => {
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
        devices: [
          "hallway_plug",
          ...extra
            .filter((each) => each.twin_of === null)
            .map((each) => each.id),
        ],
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
    devices: [
      device("coordinator", { name: "Coordinator", kind: "hub" }),
      device("hallway_plug", { name: "Hallway plug" }),
      device("landing_plug", { name: "Landing plug" }),
      device("lamp", { name: "Lamp" }),
      device("garden_sensor", { name: "Garden sensor" }),
      ...extra,
    ],
  });
  return { overview, home: readHome(overview) };
};

const answer = (links: XrayRealLink[]): XrayLinks => ({
  links,
  signals: [],
  sources: [
    {
      protocol: "zigbee",
      integration: "zha",
      entry_id: "zha-entry",
      title: "Zigbee",
      problem: null,
      listen_only: [],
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
});

const LINKS = [
  link("hallway_plug", "coordinator", {
    to_home: true,
    behind: ["hallway_plug", "garden_sensor", "lamp", "landing_plug"],
  }),
  link("landing_plug", "hallway_plug", { behind: ["landing_plug", "lamp"] }),
  link("lamp", "landing_plug", { behind: ["lamp"] }),
  link("garden_sensor", "hallway_plug", { behind: ["garden_sensor"] }),
];

const read = (links = LINKS, extra: XrayDevice[] = []) => {
  const { overview, home } = house(extra);
  const found = answer(links);
  return readFloor(
    home,
    overview,
    found,
    readConnections(home, overview, found),
    "down",
  );
};

describe("one floor", () => {
  it("draws every hop with an end here, and counts who leans on it", () => {
    const floor = read()!;
    const trunk = floor.lines.find(
      (line) => line.from.kind === "device" && line.from.id === "hallway_plug",
    )!;
    expect(trunk.to).toEqual({ kind: "device", id: "coordinator" });
    expect(trunk.behind).toHaveLength(4);
    expect(floor.homeEnds).toEqual(["coordinator"]);
    // The lamp's own hop is upstairs: no end here, no line.
    expect(floor.lines).toHaveLength(3);
  });

  it("says what comes in from elsewhere by where it comes in", () => {
    const floor = read()!;
    expect(floor.above).toEqual({
      names: ["First floor"],
      noRoom: false,
      devices: 2,
      through: [{ id: "hallway_plug", name: "Hallway plug", count: 2 }],
    });
    expect(floor.loose).toEqual({
      names: ["Garden"],
      noRoom: false,
      devices: 1,
      through: [{ id: "hallway_plug", name: "Hallway plug", count: 1 }],
    });
  });

  it("leads a way home that goes on downstairs down, not up", () => {
    const { overview, home } = house();
    const found = answer(LINKS);
    const upstairs = readFloor(
      home,
      overview,
      found,
      readConnections(home, overview, found),
      "up",
    )!;
    const out = upstairs.lines.find(
      (line) => line.from.kind === "device" && line.from.id === "landing_plug",
    )!;
    expect(out.to).toEqual({ kind: "below" });
    expect(upstairs.above).toBeUndefined();
    // The garden sensor's hop has no end up here: no band for it.
    expect(upstairs.loose).toBeUndefined();
    // Nobody downstairs goes over this floor: the floor is only named.
    expect(upstairs.below).toEqual({
      names: ["Ground floor"],
      noRoom: false,
      devices: 0,
      through: [],
    });
  });

  it("counts a thing whose other half is on a route once, as the device it draws", () => {
    // A Matter and Zigbee bulb in one: the backend names the half it saw
    // first, the picture draws the other.
    const extra = [
      device("bulb", { name: "Bulb" }),
      device("bulb_zigbee", { name: "Bulb", twin_of: "bulb" }),
    ];
    const links = [
      link("hallway_plug", "coordinator", {
        to_home: true,
        behind: ["hallway_plug", "bulb_zigbee"],
      }),
      link("bulb_zigbee", "hallway_plug", { behind: ["bulb_zigbee"] }),
    ];
    const floor = read(links, extra)!;
    const trunk = floor.lines.find(
      (line) => line.from.kind === "device" && line.from.id === "hallway_plug",
    )!;
    expect(trunk.behind.sort()).toEqual(["bulb", "hallway_plug"]);
    const own = floor.lines.find(
      (line) => line.from.kind === "device" && line.from.id === "bulb",
    );
    expect(own?.behind).toEqual(["bulb"]);
  });

  it("puts a node without a device at the end of its line", () => {
    const links = [
      link("hallway_plug", null, {
        protocol: "thread",
        entry_id: "thread-entry",
        to_node: "router-1",
        to_name: "Living-Room",
        to_home: true,
        behind: ["hallway_plug"],
      }),
    ];
    const floor = read(links)!;
    expect(floor.nodes).toEqual([
      {
        key: JSON.stringify(["thread-entry", "router-1"]),
        name: "Living-Room",
        protocol: "thread",
        home: true,
      },
    ]);
    expect(floor.lines[0]!.to).toEqual({
      kind: "node",
      key: JSON.stringify(["thread-entry", "router-1"]),
      name: "Living-Room",
    });
  });

  it("says there is nothing to count when only Bluetooth tells a way here, and no proxy is home", () => {
    const links = [
      link("coordinator", "hallway_plug", {
        protocol: "bluetooth",
        entry_id: "bt",
        to_home: true,
        behind: ["coordinator"],
      }),
    ];
    const floor = read(links)!;
    expect(floor.noTrunks).toBe(true);
    expect(floor.above).toBeUndefined();
    expect(floor.busiest).toBeUndefined();
    // A proxy hears: it is no place a network ends.
    expect(floor.homeEnds).toEqual([]);
  });

  it("names the busiest line, only when more than its own leans on it", () => {
    expect(read()!.busiest?.behind).toHaveLength(4);
    const alone = read([
      link("hallway_plug", "coordinator", { behind: ["hallway_plug"] }),
    ])!;
    expect(alone.busiest).toBeUndefined();
  });

  it("names a device here as the busiest, not a line coming in, on a tie", () => {
    const floor = read([
      link("landing_plug", "hallway_plug", {
        behind: ["landing_plug", "lamp"],
      }),
      link("hallway_plug", "coordinator", {
        to_home: true,
        behind: ["hallway_plug", "garden_sensor"],
      }),
    ])!;
    expect(floor.busiest?.from).toEqual({ kind: "device", id: "hallway_plug" });
  });

  it("counts a device from elsewhere where its way crosses into this floor", () => {
    // Past the hallway plug the routes split: fewer lean on the next hop,
    // which is still not where the landing plug comes in.
    const floor = read([
      link("landing_plug", "hallway_plug", {
        behind: ["landing_plug", "lamp", "garden_sensor"],
      }),
      link("hallway_plug", "coordinator", {
        to_home: true,
        behind: ["hallway_plug", "landing_plug"],
      }),
    ])!;
    expect(floor.above?.through).toEqual([
      { id: "hallway_plug", name: "Hallway plug", count: 2 },
    ]);
  });

  it("counts a way in at the first device here on the route, past relays without a device", () => {
    // Landing plug: R0, Hallway plug, R1, coordinator. Lamp: R0, Hallway
    // plug, coordinator. R0 and R1 have no device. The hop from R1 carries
    // fewer, but comes later on the way of the landing plug.
    const floor = read([
      link("landing_plug", null, { to_node: "r0", behind: ["landing_plug"] }),
      link("lamp", null, { to_node: "r0", behind: ["lamp"] }),
      link(null, "hallway_plug", {
        from_node: "r0",
        behind: ["landing_plug", "lamp"],
      }),
      link("hallway_plug", null, { to_node: "r1", behind: ["landing_plug"] }),
      link(null, "coordinator", {
        from_node: "r1",
        to_home: true,
        behind: ["landing_plug"],
      }),
      link("hallway_plug", "coordinator", {
        to_home: true,
        behind: ["hallway_plug", "lamp"],
      }),
    ])!;
    expect(floor.above?.through).toEqual([
      { id: "hallway_plug", name: "Hallway plug", count: 2 },
    ]);
  });

  it("follows every way of a device, not only the first, to where it comes in", () => {
    // The lamp on two networks: over Zigbee it stays upstairs, over Z-Wave
    // it comes in at the hallway plug.
    const floor = read([
      link("lamp", "landing_plug", { behind: ["lamp"] }),
      link("lamp", "hallway_plug", {
        protocol: "zwave",
        source: "zwave_js",
        entry_id: "zwave-entry",
        behind: ["lamp"],
      }),
    ])!;
    expect(floor.above?.through).toEqual([
      { id: "hallway_plug", name: "Hallway plug", count: 1 },
    ]);
  });

  it("keeps a weak hop over a node without a device on every floor that leans on it", () => {
    const floor = read([
      ...LINKS,
      link(null, "coordinator", {
        from_node: "repeater",
        from_name: "Repeater",
        strength: "weak",
        value: 40,
        to_home: true,
        behind: ["lamp", "hallway_plug"],
      }),
    ])!;
    const via = floor.connections.weak.find((way) => way.via === "Repeater");
    expect(via?.device).toEqual({ id: "hallway_plug", name: "Hallway plug" });
    expect(via?.area).toBe("Hallway");
  });

  it("keeps a weak hop over a repeater upstairs for the device here that leans on it", () => {
    const floor = read([
      ...LINKS,
      link("landing_plug", "coordinator", {
        strength: "weak",
        value: 40,
        to_home: true,
        behind: ["landing_plug", "hallway_plug"],
      }),
    ])!;
    const over = floor.connections.weak.find(
      (way) => way.via === "Landing plug",
    );
    expect(over?.device).toEqual({ id: "hallway_plug", name: "Hallway plug" });
    expect(over?.area).toBe("Hallway");
  });

  it("takes hearing over Bluetooth for no way to another floor", () => {
    const floor = read([
      link("hallway_plug", "coordinator", {
        to_home: true,
        behind: ["hallway_plug", "garden_sensor"],
      }),
      link("lamp", "hallway_plug", {
        protocol: "bluetooth",
        entry_id: "bt",
        behind: ["lamp"],
      }),
    ])!;
    expect(floor.above).toBeUndefined();
    expect(floor.lines.some((line) => line.from.kind === "above")).toBe(false);
  });

  it("calls a scanner without a device no place Bluetooth reaches home", () => {
    const floor = read([
      link("hallway_plug", null, {
        protocol: "bluetooth",
        entry_id: "bt",
        to_node: "scanner",
        to_name: "Scanner",
        to_home: true,
        behind: ["hallway_plug"],
      }),
    ])!;
    expect(floor.nodes[0]?.home).toBe(false);
  });

  it("counts a device where its way first comes in, also past a relay without a device", () => {
    const floor = read([
      link("landing_plug", "hallway_plug", {
        behind: ["landing_plug", "lamp"],
      }),
      link("hallway_plug", null, {
        to_node: "relay",
        behind: ["hallway_plug", "landing_plug", "lamp"],
      }),
      link(null, "coordinator", {
        from_node: "relay",
        to_home: true,
        behind: ["landing_plug"],
      }),
    ])!;
    expect(floor.above?.through).toEqual([
      { id: "hallway_plug", name: "Hallway plug", count: 2 },
    ]);
  });

  it("keeps a network a device here talks over too, beside the one it is drawn by", () => {
    const floor = read([
      ...LINKS,
      link("hallway_plug", "coordinator", {
        protocol: "bluetooth",
        entry_id: "bt",
        behind: ["hallway_plug"],
      }),
    ])!;
    expect(
      floor.connections.protocols.map((summary) => summary.protocol),
    ).toContain("bluetooth");
  });

  it("names a hop the busiest that carries only another device", () => {
    // Z-Wave routes by source: the plug's hop can carry a sensor while the
    // plug itself goes home another way.
    const floor = read([
      link("hallway_plug", "coordinator", {
        to_home: true,
        behind: ["garden_sensor"],
      }),
    ])!;
    expect(floor.busiest?.from).toEqual({ kind: "device", id: "hallway_plug" });
  });

  it("cuts the words beside it to this floor", () => {
    const floor = read()!;
    expect([...floor.connections.devices.keys()].sort()).toEqual([
      "coordinator",
      "hallway_plug",
    ]);
    expect(floor.connections.protocols[0]!.devices).toBe(2);
  });

  it("knows no floor that is gone", () => {
    const { overview, home } = house();
    const found = answer(LINKS);
    expect(
      readFloor(
        home,
        overview,
        found,
        readConnections(home, overview, found),
        "attic",
      ),
    ).toBeUndefined();
  });

  it("draws two lines between the same two devices apart, each with its count", () => {
    const picture = layoutFloor(
      read([
        link("hallway_plug", "coordinator", {
          to_home: true,
          behind: ["hallway_plug", "garden_sensor"],
        }),
        // The other way, on another route: Z-Wave routes by source.
        link("coordinator", "hallway_plug", {
          behind: ["coordinator", "lamp"],
        }),
      ])!,
    );
    const [one, other] = picture.lines;
    expect(one!.d).not.toBe(other!.d);
    expect(one!.middle).not.toEqual(other!.middle);

    // Apart in between, but both still end at the devices.
    const ends = (d: string) => {
      const numbers = d.match(/-?\d+(\.\d+)?/g)!.map(Number);
      return [numbers.slice(0, 2), numbers.slice(-2)]
        .map((point) => point.join(","))
        .sort();
    };
    expect(ends(other!.d)).toEqual(ends(one!.d));
  });

  it("brings a hop into a device by the side its way out does not take", () => {
    // The hallway on the right this time: its plug goes home to the left,
    // so a sensor under it comes in from the right, not over that line.
    const { overview } = house([device("sensor", { name: "Hallway sensor" })]);
    overview.floors.find((floor) => floor.id === "down")!.areas = [
      "meter",
      "hallway",
    ];
    const home = readHome(overview);
    const found = answer([
      link("hallway_plug", "coordinator", {
        to_home: true,
        behind: ["hallway_plug", "sensor"],
      }),
      link("sensor", "hallway_plug", { behind: ["sensor"] }),
    ]);
    const picture = layoutFloor(
      readFloor(
        home,
        overview,
        found,
        readConnections(home, overview, found),
        "down",
      )!,
    );
    const spot = (id: string) =>
      picture.devices.find((placed) => placed.device.id === id)!;
    const plug = spot("hallway_plug");
    // One column: the sensor right under the plug.
    expect(spot("sensor").x).toBe(plug.x);
    expect(spot("coordinator").x).toBeLessThan(plug.x);
    const hop = picture.lines.find(
      (placed) =>
        placed.line.from.kind === "device" && placed.line.from.id === "sensor",
    )!;
    const numbers = hop.d.match(/-?\d+(\.\d+)?/g)!.map(Number);

    expect(numbers[numbers.length - 2]).toBeGreaterThan(plug.x);
  });

  it("puts every count clear of the icons, the names of the rooms and the strips", () => {
    const { overview, home } = house();
    const found = answer(LINKS);
    const connections = readConnections(home, overview, found);
    for (const floorId of ["down", "up"]) {
      checkCounts(
        layoutFloor(readFloor(home, overview, found, connections, floorId)!),
      );
    }
  });
});

describe("what wraps on one floor", () => {
  it("grows the strip above to what its words need, and moves the rooms down", () => {
    const { overview, home } = house();
    const found = answer(LINKS);
    const connections = readConnections(home, overview, found);
    const floor = readFloor(home, overview, found, connections, "down")!;
    const plain = layoutFloor(floor);
    const wrapped = layoutFloor(floor, { above: 100 });

    expect(wrapped.above!.height).toBe(100);
    const down = 100 - plain.above!.height;
    expect(wrapped.rooms[0]!.y - plain.rooms[0]!.y).toBe(down);
    expect(wrapped.height - plain.height).toBe(down);
  });

  it("grows the strip below to what its words need, and the floor with it", () => {
    const { overview, home } = house();
    const found = answer(LINKS);
    const connections = readConnections(home, overview, found);
    const floor = readFloor(home, overview, found, connections, "up")!;
    const plain = layoutFloor(floor);
    const wrapped = layoutFloor(floor, { below: 90 });

    expect(wrapped.below!.height).toBe(90);
    expect(wrapped.below!.y).toBe(plain.below!.y);
    expect(wrapped.height - plain.height).toBe(90 - plain.below!.height);
  });

  it("never makes a strip or the band smaller than the room it keeps", () => {
    const { overview, home } = house();
    const found = answer(LINKS);
    const connections = readConnections(home, overview, found);
    const floor = readFloor(home, overview, found, connections, "down")!;

    expect(layoutFloor(floor, { above: 10, below: 10, band: 10 })).toEqual(
      layoutFloor(floor),
    );
  });

  it("grows a node without a device with the band, its line still coming in over its icon", () => {
    const floor = read([
      link("hallway_plug", null, {
        protocol: "thread",
        entry_id: "thread-entry",
        to_node: "router-1",
        to_name: "Living-Room",
        to_home: true,
        behind: ["hallway_plug"],
      }),
    ])!;
    const picture = layoutFloor(floor, { band: 150 });
    const [node] = picture.nodes;

    expect(node!.height).toBe(150);
    expect(node!.at[1]).toBe(node!.y + 75);
    const ends = picture.lines[0]!.d.match(/-?\d+(\.\d+)?/g)!.map(Number);
    // The line comes in at the top of the node's box, over its icon.
    expect(ends.slice(-2)).toEqual([node!.at[0], node!.y]);
  });
});

/** Every count on a floor's picture is clear of what it could cover. */
const checkCounts = (picture: ReturnType<typeof layoutFloor>) => {
  const counted = picture.lines.filter(
    (placed) => placed.line.behind.length > 1,
  );
  expect(counted.length).toBeGreaterThan(0);

  for (const { middle } of counted) {
    const [x, y] = middle;
    for (const placed of picture.devices) {
      const onIcon =
        Math.abs(placed.x - x) < FLOOR_ICON / 2 + 10 &&
        Math.abs(placed.y - y) < FLOOR_ICON / 2 + 10;
      expect(onIcon).toBe(false);
    }
    // A count is about 20 high: its half may not reach into a strip.
    for (const strip of [picture.above, picture.below]) {
      const onStrip =
        strip !== undefined &&
        y + 11 > strip.y &&
        y - 11 < strip.y + strip.height;
      expect(onStrip).toBe(false);
    }
    for (const room of picture.rooms) {
      const onTitle =
        x > room.x && x < room.x + room.width && y > room.y && y < room.y + 46;
      expect(onTitle).toBe(false);
    }
  }
};
