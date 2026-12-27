/** The Connections lens on one floor: its lines, what leans on them, and what comes in. */
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { readHome } from "../src/xray";
import {
  FLOOR_ICON,
  cardsPast,
  reachesCorner,
  wholeAtRest,
  zoomDocks,
  layoutFloor,
} from "../src/xray-connections-floor-layout";
import type { ConnectedDevice } from "../src/xray-connections";
import { type FloorLine, waysUnknown } from "../src/xray-connections-floor";
import { floorFromAnswer } from "../src/xray-connections-answer";
import { textLines } from "../src/text-lines";
import { recordedAnswer, recordedFloor } from "./connections-cases";
import { xrayOverview } from "./home-assistant";
import { pointsOf } from "./xray-hits-at";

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
  area_from_whole: false,
  icon: null,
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
        outside: false,
        position: 0,
        areas: ["landing"],
      },
      {
        id: "down",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        position: 1,
        areas: ["hallway", "meter"],
      },
    ],
    areas: [
      {
        id: "landing",
        name: "Landing",
        floor: "up",
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["landing_plug", "lamp"],
      },
      {
        id: "hallway",
        name: "Hallway",
        floor: "down",
        icon: null,
        outside: false,
        outside_from: null,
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
        outside: false,
        outside_from: null,
        devices: ["coordinator"],
      },
      {
        id: "garden",
        name: "Garden",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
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
  return recordedFloor(home, overview, found, "down");
};

describe("a long room name on a floor", () => {
  // Too long for its room, even widened for it: Japanese takes more than
  // the room makes way for, with spaces between its words and without.
  it.each([
    "東京の 大きな 玄関と 階段と 台所と 居間",
    "東京の大きな玄関と階段と台所と居間と書斎",
  ])("wraps %s, with what is in the room under it", (name) => {
    const { overview, home } = house();
    // The backend answers by id: asked with the name it was recorded with.
    const recorded = recordedAnswer(overview, answer(LINKS), {
      kind: "floor",
      id: "down",
    })!;
    const renamed = structuredClone(overview);
    renamed.areas.find((area) => area.id === "hallway")!.name = name;
    const before = layoutFloor(
      floorFromAnswer(structuredClone(recorded), home, overview, "down")!,
    );
    const picture = layoutFloor(
      floorFromAnswer(recorded, readHome(renamed), renamed, "down")!,
    );
    const hallwayOf = (drawn: typeof picture) =>
      drawn.rooms.find((room) => room.area.id === "hallway")!;
    const room = hallwayOf(picture);

    // At 15 pixels, beside its icon and its count, with a gap between.
    const lines = textLines(name, 15, room.width - 28 - 18 - 2 * 8 - 18);
    expect(lines).toBeGreaterThan(1);
    const named = 28 + 20 * (lines - 1);

    // Taller by the lines its name takes more: downwards, never up into
    // the strip of the floors above.
    expect(Math.min(...picture.rooms.map((each) => each.y))).toBe(
      Math.min(...before.rooms.map((each) => each.y)),
    );
    expect(room.height).toBe(hallwayOf(before).height + named - 28);

    // What is in it under the name, and the lane still straight across.
    const nameBox = {
      x: room.x + 14,
      y: room.y + 11,
      width: room.width - 28,
      height: named,
    };
    const plug = picture.devices.find(
      (placed) => placed.device.id === "hallway_plug",
    )!;
    expect(plug.y - FLOOR_ICON / 2).toBeGreaterThan(nameBox.y + nameBox.height);
    expect(
      new Set(
        picture.devices
          .filter((placed) => placed.lane)
          .map((placed) => placed.y),
      ).size,
    ).toBe(1);

    // A way up leaves it through its top, and no line runs through the name.
    const strokes = [
      ...picture.lines.map((line) => line.d),
      ...picture.homeLines,
    ];
    expect(
      picture.lines.some((line) =>
        pointsOf(line.d).some(([, y]) => y < room.y),
      ),
    ).toBe(true);
    for (const d of strokes) {
      for (const [x, y] of pointsOf(d)) {
        expect(
          x > nameBox.x &&
            x < nameBox.x + nameBox.width &&
            y > nameBox.y &&
            y < nameBox.y + nameBox.height,
          `${d} through the name`,
        ).toBe(false);
      }
    }
  });
});

describe("drawing one floor", () => {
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

  it("knows no floor that is gone", () => {
    const { overview, home } = house();
    const found = answer(LINKS);
    expect(recordedFloor(home, overview, found, "attic")).toBeUndefined();
  });

  // What the panel puts on top of the backend's answer: the names of where
  // a way comes in, whether there is anything to count, the busiest line.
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

  it("says there is nothing to count when only Bluetooth tells a way here, and no proxy is home", () => {
    const floor = read([
      link("coordinator", "hallway_plug", {
        protocol: "bluetooth",
        entry_id: "bt",
        to_home: true,
        behind: ["coordinator"],
      }),
    ])!;
    expect(floor.noTrunks).toBe(true);
    expect(floor.above).toBeUndefined();
    expect(floor.busiest).toBeUndefined();
    // A proxy hears: it is no place a network ends.
    expect(floor.homeEnds).toEqual([]);
    expect(read()!.noTrunks).toBe(false);
  });

  it("names the busiest line, only when more than its own leans on it", () => {
    expect(read()!.busiest?.behind).toHaveLength(4);
    const alone = read([
      link("hallway_plug", "coordinator", { behind: ["hallway_plug"] }),
    ])!;
    expect(alone.busiest).toBeUndefined();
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
    const picture = layoutFloor(recordedFloor(home, overview, found, "down")!);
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
    for (const floorId of ["down", "up"]) {
      checkCounts(layoutFloor(recordedFloor(home, overview, found, floorId)!));
    }
  });
});

describe("what wraps on one floor", () => {
  it("grows the strip above to what its words need, and moves the rooms down", () => {
    const { overview, home } = house();
    const found = answer(LINKS);
    const floor = recordedFloor(home, overview, found, "down")!;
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
    const floor = recordedFloor(home, overview, found, "up")!;
    const plain = layoutFloor(floor);
    const wrapped = layoutFloor(floor, { below: 90 });

    expect(wrapped.below!.height).toBe(90);
    expect(wrapped.below!.y).toBe(plain.below!.y);
    expect(wrapped.height - plain.height).toBe(90 - plain.below!.height);
  });

  it("never makes a strip or the band smaller than the room it keeps", () => {
    const { overview, home } = house();
    const found = answer(LINKS);
    const floor = recordedFloor(home, overview, found, "down")!;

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

describe("what is not in view at rest", () => {
  // Three rooms side by side, 200 wide each, 40 apart.
  const card = (x: number) => ({ x, y: 0, width: 200, height: 100 });
  const cards = [card(0), card(240), card(480)];

  it("counts nothing when every card is whole in view", () => {
    expect(cardsPast(cards, { x: 16, scale: 1 }, 720)).toEqual({
      left: [],
      right: [],
    });
  });

  it("counts the cards past the right edge, nearest first", () => {
    const past = cardsPast(cards, { x: 16, scale: 1 }, 390);

    expect(past.left).toEqual([]);
    expect(past.right).toEqual([card(240), card(480)]);
  });

  it("counts the cards past the left edge, nearest first", () => {
    // Opened on its other end, where Home Assistant is.
    const past = cardsPast(cards, { x: 390 - 16 - 680, scale: 1 }, 390);

    expect(past.left).toEqual([card(240), card(0)]);
    expect(past.right).toEqual([]);
  });

  it("counts nothing before the box is measured", () => {
    expect(cardsPast(cards, { x: 16, scale: 1 }, 0)).toEqual({
      left: [],
      right: [],
    });
  });
});

describe("a card whole at rest", () => {
  // A room of three columns is 380 wide: on a phone 390 wide, 24 from the
  // edge, its count is cut a few pixels.
  const room = { x: 0, width: 380 };
  const other = { x: 420, width: 200 };

  it("moves the view left just enough for the first card to show whole", () => {
    const view = wholeAtRest({ x: 24, y: 100, scale: 1 }, [room, other], 390);

    expect(view.x + room.width).toBeLessThanOrEqual(390 - 4);
    expect(view.x).toBeGreaterThanOrEqual(4);
    expect(view.y).toBe(100);
  });

  it("leaves a view alone when the card fits, or could never fit", () => {
    const roomy = { x: 24, y: 100, scale: 1 };
    expect(wholeAtRest(roomy, [room, other], 720)).toEqual(roomy);
    // Wider than the box: no nudge makes it whole, the picture pans.
    expect(wholeAtRest(roomy, [{ x: 0, width: 500 }], 390)).toEqual(roomy);
  });

  it("leaves a view alone when a card is cut at the left edge", () => {
    // Opened on Home Assistant at 414, in the first room, cut at the left:
    // making the next room whole would push Home Assistant out of view.
    const view = { x: -200, y: 100, scale: 1 };
    const cards = [
      { x: 0, width: 492 },
      { x: 506, width: 380 },
    ];

    expect(wholeAtRest(view, cards, 390)).toEqual(view);
  });
});

describe("the zoom in its corner", () => {
  // The zoom floats 16 from the box's right and bottom: 42 wide, 106 tall.
  const corner = { width: 42, height: 106, margin: 16 };
  // The first floor at 1100 by 800: the office ends 30 into the corner.
  const box = { width: 760, height: 620 };
  const office = { x: 420, y: 300, width: 330, height: 220 };
  const hallway = { x: 0, y: 300, width: 380, height: 220 };
  const view = { x: 24, y: 0, scale: 1 };

  it("docks when a card at rest reaches its corner", () => {
    expect(reachesCorner([hallway, office], view, box, corner)).toBe(true);
  });

  it("floats when every card ends before it", () => {
    expect(reachesCorner([hallway], view, box, corner)).toBe(false);
    // Ends 2 above the zoom's top: 620 - 16 - 106 = 498.
    const short = { ...office, height: 196 };
    expect(reachesCorner([hallway, short], view, box, corner)).toBe(false);
  });

  it("judges the card where the view draws it", () => {
    // Panned left by the whole office: nothing is in the corner anymore.
    expect(reachesCorner([office], { ...view, x: -400 }, box, corner)).toBe(
      false,
    );
    // Drawn at half the size, the office ends far above the corner.
    expect(reachesCorner([office], { ...view, scale: 0.5 }, box, corner)).toBe(
      false,
    );
  });

  // The frame under the picture: 44 tall with the zoom floating, 58 with
  // the zoom docked in it. The two share 664 with the box.
  const FRAME = 44;
  const DOCKED_FRAME = 58;
  const SHARED = box.height + FRAME;
  const laidOut = (width: number, docked: boolean) => {
    const frame = docked ? DOCKED_FRAME : FRAME;
    return {
      box: { width, height: SHARED - frame },
      frame: { height: frame, floating: FRAME },
    };
  };

  it("stays docked once docked, with its corner free", () => {
    // Fits the picture to the box's height, like a room does: what the fit
    // is handed decides where the office ends.
    const seen: number[] = [];
    const fit = (space: { width: number; height: number }) => {
      seen.push(space.height);
      return { x: 24, y: 0, scale: 1 };
    };
    const floating = laidOut(760, false);
    expect(zoomDocks([office], fit, floating.box, floating.frame, corner)).toBe(
      true,
    );

    // Docked, the box is 14 shorter and nothing is in the corner: the
    // picture as drawn gives no reason to dock. Judged on the box as it is
    // with the zoom floating, it stays docked.
    const docked = laidOut(760, true);
    expect(zoomDocks([office], fit, docked.box, docked.frame, corner)).toBe(
      true,
    );
    expect(seen).toEqual([620, 620]);
  });

  it("makes one decision per width while the window is resized", () => {
    // Narrower, the corner moves left into the office: below 832 the zoom
    // covers it. At every width, the decision laid out stays the decision.
    const fit = () => view;
    let docks = false;
    const flips: number[] = [];
    for (let width = 1100; width >= 700; width -= 2) {
      const now = laidOut(width, docks);
      const next = zoomDocks([office], fit, now.box, now.frame, corner);

      const after = laidOut(width, next);
      expect(zoomDocks([office], fit, after.box, after.frame, corner)).toBe(
        next,
      );

      if (next !== docks) {
        flips.push(width);
        docks = next;
      }
    }
    expect(flips).toEqual([830]);

    // And back: wider again, it floats once.
    const wide = laidOut(1100, true);
    expect(zoomDocks([office], fit, wide.box, wide.frame, corner)).toBe(false);
  });

  it("floats until the frame was measured with the zoom floating", () => {
    const fit = () => view;
    expect(
      zoomDocks([office], fit, box, { height: FRAME, floating: 0 }, corner),
    ).toBe(false);
  });
});

describe("whose way on a floor is not known", () => {
  const device = (id: string) =>
    ({ id, name: id, way: "zigbee" }) as unknown as ConnectedDevice;
  const line = (from: string, throughHub: boolean) =>
    ({
      protocol: "zigbee",
      from: { kind: "device", id: from },
      behind: [from],
      throughHub,
    }) as unknown as FloorLine;

  it("knows a device with a way of its own", () => {
    expect(
      waysUnknown({
        lines: [line("plug", false)],
        homeEnds: ["coordinator"],
        connections: {
          devices: new Map([
            ["plug", device("plug")],
            ["coordinator", device("coordinator")],
          ]),
        },
      }).unknown,
    ).toBe(false);
  });

  it("does not know one only drawn to its hub: the hops are not known", () => {
    expect(
      waysUnknown({
        lines: [line("plug", false), line("bulb", true)],
        homeEnds: ["coordinator"],
        connections: {
          devices: new Map([
            ["plug", device("plug")],
            ["bulb", device("bulb")],
            ["coordinator", device("coordinator")],
          ]),
        },
      }).unknown,
    ).toBe(true);
  });
});
