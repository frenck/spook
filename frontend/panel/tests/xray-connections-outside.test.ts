/**
 * What is marked outside, in the Connections lens on the whole home: apart
 * from the house, like Rooms has it. A line between the house and the
 * column of Outside beside it runs along the ground: down a wall of the
 * house, along the ground, and up the gap between the house and the column.
 * A line within Outside stays there. A line that starts and ends in the
 * house runs as it always did.
 */
import { createHash } from "node:crypto";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import {
  countWidth,
  nameHeight,
  readHome,
  type Box,
  type Home,
  type Layout,
} from "../src/xray";
import type {
  ConnectedDevice,
  ConnectionNode,
  Connections,
  HomeLine,
  Way,
} from "../src/xray-connections";
import { connectionsFromAnswer } from "../src/xray-connections-answer";
import { TUBE, widthOf } from "../src/xray-connections-drawing";
import {
  ICON,
  connectionSizes,
  lineWords,
  placeConnections,
  type ConnectionsPicture,
} from "../src/xray-connections-layout";
import { layoutLook, type LookOptions } from "../src/xray-look-layout";
import { loadCases } from "./connections-cases";
import { xrayOverview } from "./home-assistant";
import { pointsOf } from "./xray-hits-at";

/** What the page asks of the layout: Outside apart, like Rooms. */
const PAGE: LookOptions = { outsideBeside: true };

type Point = [number, number];

const device = (id: string): XrayDevice => ({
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
});

interface Room {
  id: string;
  /** Its id when not given. */
  name?: string;
  floor: string | null;
  outside: boolean;
  devices: string[];
}

const homeOf = (
  floors: { id: string; outside: boolean }[],
  rooms: Room[],
  noRoom: string[] = [],
): Home =>
  readHome(
    xrayOverview({
      floors: floors.map((floor, index) => ({
        id: floor.id,
        name: floor.id,
        level: floors.length - index,
        icon: null,
        outside: floor.outside,
        position: index,
        areas: rooms
          .filter((room) => room.floor === floor.id)
          .map((room) => room.id),
      })),
      areas: rooms.map((room) => ({
        id: room.id,
        name: room.name ?? room.id,
        floor: room.floor,
        icon: null,
        outside: room.outside,
        outside_from: room.outside
          ? floors.find((floor) => floor.id === room.floor)?.outside
            ? ("floor" as const)
            : ("area" as const)
          : null,
        devices: room.devices,
      })),
      devices: [...rooms.flatMap((room) => room.devices), ...noRoom].map(
        device,
      ),
      no_room: noRoom,
    }),
  );

/** A device on the lens: its network, and the hub it is behind. */
interface Drawn {
  id: string;
  way: Way;
  hub?: string;
  passesOn?: boolean;
}

const connected = ({ id, way, hub, passesOn }: Drawn): ConnectedDevice =>
  ({
    id,
    name: id,
    kind: "device",
    domain: "light",
    device_class: null,
    icon: null,
    way,
    hub,
    passesOn: passesOn ?? false,
    strength: "strong",
    measured: undefined,
  }) as ConnectedDevice;

const homeLine = (
  from: string,
  to: string | undefined,
  protocol: HomeLine["protocol"],
  extra: Partial<HomeLine> = {},
): HomeLine => ({
  key: `${protocol}:${from}>${to ?? extra.node ?? ""}`,
  protocol,
  from,
  to,
  strength: "strong",
  strengthByWord: false,
  probably: false,
  throughHub: false,
  status: undefined,
  unreachableBy: undefined,
  statusLast: false,
  backbone: false,
  ...extra,
});

const connectionsOf = (
  devices: Drawn[],
  lines: HomeLine[],
  nodes: ConnectionNode[] = [],
): Connections =>
  ({
    devices: new Map(devices.map((each) => [each.id, connected(each)])),
    lines,
    nodes,
    protocols: [],
    hidden: [],
    reachOnly: [],
    listenOnly: [],
    weak: [],
    oldest: undefined,
    nothing: false,
  }) as unknown as Connections;

const draw = (
  home: Home,
  connections: Connections,
  frame: number,
  options: LookOptions = PAGE,
) => {
  const layout = layoutLook(
    home,
    connectionSizes(connections, home.noRoom),
    frame,
    (area) => area.devices.length > 0,
    undefined,
    options,
  );
  const picture = placeConnections(layout, connections, home.noRoom, {
    under: true,
  });
  return { layout, picture };
};

/** The wall of the house: its sides and its ground. */
const wallOf = (layout: Layout) => {
  const wall = layout.lines.find((line) => line.kind === "wall")!;
  const [, left, , ground, right] = wall.d
    .match(/M([\d.]+) ([\d.]+)V([\d.]+)H([\d.]+)/u)!
    .map(Number);
  return { left: left!, ground: ground!, right: right! };
};

/** Where a path crosses the upright at `x`: the heights it crosses it at. */
const crossingsAt = (d: string, x: number): number[] => {
  const points = pointsOf(d);
  const ys: number[] = [];
  for (let index = 1; index < points.length; index++) {
    const [ax, ay] = points[index - 1]!;
    const [bx, by] = points[index]!;
    if ((ax - x) * (bx - x) < 0 || (bx === x && ax !== x)) {
      ys.push(ay + ((by - ay) * (x - ax)) / (bx - ax));
    }
  }
  return ys;
};

const near = ([x, y]: Point, [ax, ay]: Point, reach = ICON / 2) =>
  Math.abs(x - ax) <= reach && Math.abs(y - ay) <= reach;

const within = ([x, y]: Point, box: Box, inset = 0) =>
  x > box.x + inset &&
  x < box.x + box.width - inset &&
  y > box.y + inset &&
  y < box.y + box.height - inset;

/** Everything Outside says: its head, a floor's name, an empty floor's words. */
const outsideWords = (layout: Layout): Box[] => [
  ...(layout.outside
    ? [
        layout.outside.head,
        ...layout.outside.parts.flatMap((part) =>
          [part.caption, part.empty].filter(
            (box): box is Box => box !== undefined,
          ),
        ),
      ]
    : []),
  ...(layout.nothingInside ?? []),
];

/** The middle of the gap between the house and the column beside it. */
const gapMiddle = (layout: Layout) =>
  (wallOf(layout).right + layout.outside!.head.x) / 2;

/** The bottom of the lowest room in the house. */
const lowestRoom = (layout: Layout) =>
  Math.max(
    ...layout.tiles
      .filter((tile) => tile.y < wallOf(layout).ground && !tile.outside)
      .map((tile) => tile.y + tile.height),
  );

/**
 * Four storeys, tall enough for Outside to stand beside them: a kitchen
 * with the Zigbee coordinator and a plug, a hallway with a bridge, a lamp
 * in the attic, a speaker in the study. In the garden, marked outside, a sensor on Zigbee and
 * two bulbs behind the bridge. On the terrace, marked outside too, a socket
 * on Zigbee through the sensor.
 */
const garden = () => {
  const home = homeOf(
    [
      { id: "loft", outside: false },
      { id: "up", outside: false },
      { id: "mid", outside: false },
      { id: "down", outside: false },
    ],
    [
      { id: "study", floor: "loft", outside: false, devices: ["speaker"] },
      { id: "attic", floor: "up", outside: false, devices: ["lamp"] },
      { id: "bedroom", floor: "mid", outside: false, devices: [] },
      {
        id: "kitchen",
        floor: "down",
        outside: false,
        devices: ["coordinator", "plug"],
      },
      { id: "hallway", floor: "down", outside: false, devices: ["bridge"] },
      {
        id: "garden",
        floor: "down",
        outside: true,
        devices: ["sensor", "bulb_1", "bulb_2"],
      },
      { id: "terrace", floor: "down", outside: true, devices: ["socket"] },
    ],
  );
  const connections = connectionsOf(
    [
      { id: "coordinator", way: "zigbee", passesOn: true },
      { id: "plug", way: "zigbee" },
      { id: "lamp", way: "zigbee" },
      { id: "speaker", way: "wifi" },
      { id: "sensor", way: "zigbee", passesOn: true },
      { id: "socket", way: "zigbee" },
      { id: "bridge", way: "unread" },
      { id: "bulb_1", way: "hub", hub: "bridge" },
      { id: "bulb_2", way: "hub", hub: "bridge" },
    ],
    [
      homeLine("sensor", "coordinator", "zigbee"),
      homeLine("socket", "sensor", "zigbee"),
      homeLine("lamp", "coordinator", "zigbee"),
      homeLine("plug", "coordinator", "zigbee"),
      homeLine("bulb_1", "bridge", "hub", { throughHub: true }),
      homeLine("bulb_2", "bridge", "hub", { throughHub: true }),
    ],
  );
  return { home, connections };
};

const iconOf = (picture: ConnectionsPicture, id: string): Point => {
  const icon = picture.icons.find((each) => each.device.id === id)!;
  return [icon.x, icon.y];
};

const lineOf = (picture: ConnectionsPicture, key: string) =>
  picture.lines.find((placed) => placed.line.key === key)!;

describe("what is marked outside, on the Connections lens", () => {
  it("stands beside the house on a wide screen, under it on a phone", () => {
    const { home, connections } = garden();

    expect(draw(home, connections, 1100).layout.outside?.beside).toBe(true);
    expect(draw(home, connections, 390).layout.outside?.beside).toBe(false);
  });

  it.each([1100, 1280, 1440])(
    "runs a line from the garden to the house along the ground, %s wide",
    (frame) => {
      const { home, connections } = garden();
      const { layout, picture } = draw(home, connections, frame);
      const line = lineOf(picture, "zigbee:sensor>coordinator");
      const points = pointsOf(line.d);

      expect(layout.outside?.beside).toBe(true);
      expect(near(points[0]!, iconOf(picture, "sensor"))).toBe(true);
      expect(
        near(points[points.length - 1]!, iconOf(picture, "coordinator")),
      ).toBe(true);
      // Between the house and the column only along the ground: under the
      // lowest room, over the ground line.
      const crossings = crossingsAt(line.d, gapMiddle(layout));
      expect(crossings.length).toBeGreaterThan(0);
      for (const y of crossings) {
        expect(y).toBeGreaterThan(lowestRoom(layout));
        expect(y).toBeLessThan(wallOf(layout).ground);
      }
    },
  );

  it.each([1100, 1280, 1440])(
    "joins the bulbs of the garden in one trunk to the bridge, along the ground, %s wide",
    (frame) => {
      const { home, connections } = garden();
      const { layout, picture } = draw(home, connections, frame);

      expect(layout.outside?.beside).toBe(true);
      expect(picture.trunks).toHaveLength(1);
      const trunk = picture.trunks[0]!;
      expect([...trunk.lines].sort()).toEqual([
        "hub:bulb_1>bridge",
        "hub:bulb_2>bridge",
      ]);
      const trunkPoints = pointsOf(trunk.d);
      expect(
        near(trunkPoints[trunkPoints.length - 1]!, iconOf(picture, "bridge")),
      ).toBe(true);
      for (const key of trunk.lines) {
        const own = pointsOf(lineOf(picture, key).d);
        expect(own[own.length - 1]![0]).toBeCloseTo(trunkPoints[0]![0], 1);
        expect(own[own.length - 1]![1]).toBeCloseTo(trunkPoints[0]![1], 1);
      }
      const crossings = crossingsAt(trunk.d, gapMiddle(layout));
      expect(crossings.length).toBeGreaterThan(0);
      for (const y of crossings) {
        expect(y).toBeGreaterThan(lowestRoom(layout));
        expect(y).toBeLessThan(wallOf(layout).ground);
      }
    },
  );

  it.each([1100, 1280, 1440])(
    "keeps a line between two areas outside out of the house, %s wide",
    (frame) => {
      const { home, connections } = garden();
      const { layout, picture } = draw(home, connections, frame);
      const line = lineOf(picture, "zigbee:socket>sensor");

      expect(layout.outside?.beside).toBe(true);
      expect(crossingsAt(line.d, gapMiddle(layout))).toEqual([]);
      for (const point of pointsOf(line.d)) {
        expect(point[0]).toBeGreaterThan(gapMiddle(layout));
      }
    },
  );

  it("keeps the walls of a narrow house out of Outside, past a long name of a node", () => {
    // A storey of one room each, Outside beside them, and a border router
    // with a name that makes the box of nodes under the house wider than
    // the house.
    const floors = ["f0", "f1", "f2", "f3"].map((id) => ({
      id,
      outside: false,
    }));
    const home = homeOf(floors, [
      ...floors.map((floor, index) => ({
        id: `r${index}`,
        floor: floor.id,
        outside: false,
        devices: [`d${index}`],
      })),
      { id: "garden", floor: "f0", outside: true, devices: ["sensor"] },
    ]);
    const connections = connectionsOf(
      [
        { id: "d0", way: "thread" },
        { id: "d1", way: "zigbee" },
        { id: "d2", way: "zigbee" },
        { id: "d3", way: "zigbee" },
        { id: "sensor", way: "zigbee" },
      ],
      [
        homeLine("sensor", "d1", "zigbee"),
        homeLine("d0", undefined, "thread", { node: "thread:br" }),
      ],
      [
        {
          key: "thread:br",
          protocol: "thread",
          name: "The border router in the meter cupboard under the stairs",
          home: true,
        },
      ],
    );
    const { layout, picture } = draw(home, connections, 760);
    const nodes = picture.nodes!;

    expect(layout.outside?.beside).toBe(true);
    expect(nodes.box.x + nodes.box.width).toBeGreaterThan(
      layout.outside!.head.x,
    );

    // To Outside: between the house and the column only along the ground,
    // and never through what Outside says.
    const line = lineOf(picture, "zigbee:sensor>d1");
    const points = pointsOf(line.d);
    expect(near(points[0]!, iconOf(picture, "sensor"))).toBe(true);
    expect(near(points[points.length - 1]!, iconOf(picture, "d1"))).toBe(true);
    for (const y of crossingsAt(line.d, gapMiddle(layout))) {
      expect(y).toBeGreaterThan(lowestRoom(layout));
      expect(y).toBeLessThan(wallOf(layout).ground);
    }
    for (const point of points) {
      expect(
        outsideWords(layout).some((box) => within(point, box)),
        `through what Outside says at ${point.join(",")}`,
      ).toBe(false);
    }

    // To the node: down the left wall and in, still at its icon.
    const toNode = pointsOf(lineOf(picture, "thread:d0>thread:br").d);
    const icon = nodes.icons.find((each) => each.node.key === "thread:br")!;
    expect(near(toNode[toNode.length - 1]!, [icon.x, icon.y])).toBe(true);
    for (const point of toNode) {
      expect(point[0]).toBeLessThan(wallOf(layout).right);
    }
  });

  it.each([390, 600])(
    "runs no line through what Outside says, under the house, %s wide",
    (frame) => {
      const { home, connections } = garden();
      const { layout, picture } = draw(home, connections, frame);
      const words = outsideWords(layout);

      expect(layout.outside?.beside).toBe(false);
      for (const placed of [...picture.lines, ...picture.trunks]) {
        for (const point of pointsOf(placed.d)) {
          expect(
            words.some((box) => within(point, box)),
            `${"line" in placed ? placed.line.key : placed.key} at ${point.join(",")}`,
          ).toBe(false);
        }
      }
    },
  );
});

// The same homes every run: a small seeded random.
const random = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

const NETWORKS: Way[] = ["zigbee", "zwave", "thread", "wifi", "hub"];

/**
 * A made-up home: storeys of rooms, areas on no floor, areas marked
 * outside on a floor or on none, a floor marked outside now and then, a
 * device or two in no room yet. Devices on a few networks, each with a
 * line to another on its network, a Zigbee coordinator, a bridge with
 * devices behind it, and a Thread border router without a device.
 */
const madeUpHome = (next: () => number, nextName: () => number) => {
  const between = (low: number, high: number, from = next) =>
    low + Math.floor(from() * (high - low + 1));
  const floors = Array.from({ length: between(0, 5) }, (_, index) => ({
    id: `f${index}`,
    outside: next() < 0.15,
  }));
  const rooms: Room[] = [];
  // Now and then a name that wraps on its tile: words, or one long word.
  // Of a random of its own, so the homes are the same homes as before.
  const nameOf = (id: string) => {
    const kind = nextName();
    if (kind < 0.15) {
      const words = between(4, 12, nextName);
      return `${id} ${Array.from({ length: words }, () => "room").join(" ")}`;
    }
    return kind < 0.3 ? `${id}${"x".repeat(between(25, 60, nextName))}` : id;
  };
  const add = (floor: string | null, outside: boolean) => {
    const id = `r${rooms.length}${"x".repeat(between(1, 10))}`;
    rooms.push({
      id,
      name: nameOf(id),
      floor,
      outside,
      devices: Array.from(
        { length: between(0, 4) },
        (_, index) => `${id}-${index}`,
      ),
    });
  };
  for (const floor of floors) {
    for (let count = between(0, 4); count > 0; count--) {
      add(floor.id, floor.outside);
    }
  }
  for (let count = between(0, 2); count > 0; count--) {
    add(null, false);
  }
  for (let count = between(1, 5); count > 0; count--) {
    add(
      floors.length > 0 && next() < 0.6
        ? floors[between(0, floors.length - 1)]!.id
        : null,
      true,
    );
  }
  const noRoom = Array.from(
    { length: between(0, 2) },
    (_, index) => `n${index}`,
  );
  const everyDevice = [...rooms.flatMap((room) => room.devices), ...noRoom];

  // A coordinator and a bridge, somewhere.
  const pick = () => everyDevice[between(0, everyDevice.length - 1)]!;
  const coordinator = everyDevice.length > 0 ? pick() : undefined;
  const bridge = everyDevice.length > 1 ? pick() : undefined;
  const drawn: Drawn[] = everyDevice.map((id) => {
    if (id === coordinator) {
      return { id, way: "zigbee", passesOn: true };
    }
    if (id === bridge) {
      return { id, way: "unread" };
    }
    const way = NETWORKS[between(0, NETWORKS.length - 1)]!;
    return way === "hub" && bridge
      ? { id, way, hub: bridge }
      : { id, way: way === "hub" ? "wifi" : way };
  });

  const lines: HomeLine[] = [];
  const nodes: ConnectionNode[] = [
    { key: "thread:br", protocol: "thread", name: "Border router", home: true },
  ];
  for (const each of drawn) {
    if (each.way === "hub") {
      lines.push(homeLine(each.id, each.hub, "hub", { throughHub: true }));
      continue;
    }
    if (each.way === "unread" || each.id === coordinator) {
      continue;
    }
    if (each.way === "thread" && next() < 0.5) {
      lines.push(homeLine(each.id, undefined, "thread", { node: "thread:br" }));
      continue;
    }
    const others = drawn.filter(
      (other) => other.id !== each.id && other.way === each.way,
    );
    const to =
      each.way === "zigbee" && coordinator && next() < 0.5
        ? coordinator
        : others[between(0, others.length - 1)]?.id;
    if (to !== undefined) {
      lines.push(homeLine(each.id, to, each.way as HomeLine["protocol"]));
    }
  }
  const usedNodes = nodes.filter((node) =>
    lines.some((line) => line.node === node.key),
  );
  return {
    home: homeOf(floors, rooms, noRoom),
    connections: connectionsOf(drawn, lines, usedNodes),
  };
};

/** The lane a line keeps: its network's, a line to a hub one of its own. */
const laneOf = (line: HomeLine) =>
  line.throughHub ? `hub:${line.protocol}` : line.protocol;
const laneWidth = (lane: string) =>
  lane.startsWith("hub:") ? TUBE : widthOf("strong");

/** The straight stretches of a path, upright or across. */
const stretchesOf = (d: string) => {
  const points = pointsOf(d);
  const stretches: { across: boolean; at: number; from: number; to: number }[] =
    [];
  for (let index = 1; index < points.length; index++) {
    const [ax, ay] = points[index - 1]!;
    const [bx, by] = points[index]!;
    const across = Math.abs(ay - by) < 0.01 && Math.abs(ax - bx) > 0.01;
    const upright = Math.abs(ax - bx) < 0.01 && Math.abs(ay - by) > 0.01;
    if (!across && !upright) {
      continue;
    }
    const at = across ? ay : ax;
    const [from, to] = across
      ? [Math.min(ax, bx), Math.max(ax, bx)]
      : [Math.min(ay, by), Math.max(ay, by)];
    const last = stretches[stretches.length - 1];
    if (last && last.across === across && Math.abs(last.at - at) < 0.01) {
      last.from = Math.min(last.from, from);
      last.to = Math.max(last.to, to);
    } else {
      stretches.push({ across, at, from, to });
    }
  }
  return stretches;
};

describe("Outside on the Connections lens, over many homes", () => {
  it("ends every line at its icons, keeps lines to Outside clear, the house's as they are", () => {
    const next = random(9127);
    const nextName = random(4271);
    let besideSeen = 0;
    let underSeen = 0;
    let acrossSeen = 0;
    let wrappedSeen = 0;

    for (let homeIndex = 0; homeIndex < 250; homeIndex++) {
      const { home, connections } = madeUpHome(next, nextName);
      const areaOf = new Map<string, string>();
      for (const area of [
        ...home.floors.flatMap((floor) => floor.areas),
        ...home.loose,
      ]) {
        for (const each of area.devices) {
          areaOf.set(each.id, area.id);
        }
      }

      for (const frame of [390, 700, 1000, 1184, 1440, 1920]) {
        const where = `home ${homeIndex} at ${frame}`;
        const { layout, picture } = draw(home, connections, frame);
        // What is wrong, said: one list a picture, checked at once.
        const wrong: string[] = [];
        const outside = new Set(
          layout.outside?.parts.flatMap((part) => part.areas) ?? [],
        );
        const isOutside = (id: string | undefined) =>
          id !== undefined && outside.has(areaOf.get(id) ?? "");
        const icons = new Map(
          picture.icons.map((icon) => [icon.device.id, [icon.x, icon.y]]),
        ) as Map<string, Point>;
        const nodeIcons = new Map(
          (picture.nodes?.icons ?? []).map((icon) => [
            icon.node.key,
            [icon.x, icon.y],
          ]),
        ) as Map<string, Point>;
        const trunks = new Map(
          picture.trunks.map((trunk) => [trunk.key, trunk]),
        );
        const rooms: { name: string; box: Box }[] = [
          ...layout.tiles.map((tile) => ({ name: tile.area.id, box: tile })),
          ...(picture.corner
            ? [{ name: "No room yet", box: picture.corner }]
            : []),
        ];
        const roomOf = (id: string) =>
          rooms.find(({ name }) => name === (areaOf.get(id) ?? "No room yet"));
        const words = [
          ...lineWords(layout, picture.corner, picture.nodes),
          ...outsideWords(layout),
        ];
        // The name of every room, as many lines as it wraps to: no line
        // runs through it, its own room's or another's.
        const names = layout.tiles.map((tile) => {
          const height = nameHeight(
            tile.area,
            tile.width,
            countWidth(tile.area.devices.length),
          );
          if (height > 20) {
            wrappedSeen++;
          }
          return {
            name: tile.area.id,
            box: {
              x: tile.x + 12,
              y: tile.y + 11,
              width: tile.width - 24,
              height,
            },
          };
        });
        for (const placed of [...picture.lines, ...picture.trunks]) {
          const d = placed.d;
          const through = names.find(({ box }) =>
            pointsOf(d).some((point) => within(point, box)),
          );
          if (through) {
            wrong.push(`${d} through the name of ${through.name}`);
          }
        }
        const beside = layout.outside?.beside === true;
        const middle = beside ? gapMiddle(layout) : Infinity;
        if (beside) {
          besideSeen++;
        } else if (layout.outside) {
          underSeen++;
        }

        // What a stroke may run through: its own ends' icons and rooms.
        const keepsClear = (name: string, d: string, ends: string[]) => {
          const endRooms = ends.map(roomOf);
          const otherRooms = rooms.filter((room) => !endRooms.includes(room));
          const otherIcons = [...icons]
            .filter(([id]) => !ends.includes(id))
            .map(([id, [x, y]]) => ({
              id,
              box: {
                x: x - ICON / 2,
                y: y - ICON / 2,
                width: ICON,
                height: ICON,
              },
            }));
          for (const point of pointsOf(d)) {
            const room = otherRooms.find(({ box }) => within(point, box, 1));
            const icon = otherIcons.find(({ box }) => within(point, box, 1));
            if (room) {
              wrong.push(`${name} through ${room.name} at ${point.join(",")}`);
            } else if (icon) {
              wrong.push(`${name} through the icon of ${icon.id}`);
            } else if (words.some((box) => within(point, box))) {
              wrong.push(`${name} through words at ${point.join(",")}`);
            } else {
              continue;
            }
            return;
          }
        };

        // A stroke of the house stays in the house, clear of the column.
        const staysHome = (name: string, d: string) => {
          if (pointsOf(d).some(([x]) => x >= middle)) {
            wrong.push(`${name} goes over to the column`);
          }
        };

        // Every line ends at its icons: a line to a hub elsewhere at the
        // start of its trunk, and the trunk at the hub.
        for (const placed of picture.lines) {
          const { line } = placed;
          const points = pointsOf(placed.d);
          const last = points[points.length - 1]!;
          if (!near(points[0]!, icons.get(line.from)!)) {
            wrong.push(`${line.key} does not start at its icon`);
          }
          const trunk = placed.trunk ? trunks.get(placed.trunk) : undefined;
          const end = trunk
            ? near(last, pointsOf(trunk.d)[0]!, 0.15) &&
              trunk.lines.includes(line.key)
            : near(
                last,
                line.to === undefined
                  ? nodeIcons.get(line.node!)!
                  : icons.get(line.to)!,
              );
          if (!end) {
            wrong.push(`${line.key} does not end at its icon or trunk`);
          }

          if (isOutside(line.from) || isOutside(line.to)) {
            acrossSeen++;
            keepsClear(
              line.key,
              placed.d,
              trunk ? [line.from] : [line.from, line.to ?? ""],
            );
          } else if (beside) {
            staysHome(line.key, placed.d);
          }
        }
        for (const trunk of picture.trunks) {
          const points = pointsOf(trunk.d);
          if (!near(points[points.length - 1]!, icons.get(trunk.hub)!)) {
            wrong.push(`${trunk.key} does not end at its hub`);
          }
          const from = trunk.lines.map(
            (key) =>
              picture.lines.find((placed) => placed.line.key === key)!.line
                .from,
          );
          if (isOutside(from[0]) || isOutside(trunk.hub)) {
            keepsClear(`trunk ${trunk.key}`, trunk.d, [...from, trunk.hub]);
          } else if (beside) {
            staysHome(`trunk ${trunk.key}`, trunk.d);
          }
        }

        if (beside) {
          // Never wider than the frame, and every line in the picture.
          if (layout.width > frame || picture.width > frame) {
            wrong.push(`${picture.width} wide`);
          }
          for (const placed of [...picture.lines, ...picture.trunks]) {
            if (pointsOf(placed.d).some(([x]) => x < 0 || x > picture.width)) {
              wrong.push(`${placed.d} past the picture`);
            }
          }

          // Between the house and the column, each network keeps its
          // lane: no two lanes lie on each other, along the ground or up
          // the gap.
          const left = wallOf(layout).right;
          const right = layout.outside!.head.x;
          const strokes = [
            ...picture.lines.map((placed) => ({
              lane: laneOf(placed.line),
              d: placed.d,
            })),
            ...picture.trunks.map((trunk) => ({
              lane: `hub:${trunk.protocol}`,
              d: trunk.d,
            })),
          ];
          const inGap = strokes.flatMap(({ lane, d }) =>
            stretchesOf(d)
              .map((stretch) =>
                stretch.across
                  ? {
                      ...stretch,
                      from: Math.max(stretch.from, left),
                      to: Math.min(stretch.to, right),
                    }
                  : stretch,
              )
              .filter((stretch) =>
                stretch.across
                  ? stretch.to - stretch.from > 1
                  : stretch.at > left && stretch.at < right,
              )
              .map((stretch) => ({ lane, ...stretch })),
          );
          inGap.forEach((one, index) => {
            for (const other of inGap.slice(index + 1)) {
              if (
                one.lane !== other.lane &&
                one.across === other.across &&
                Math.min(one.to, other.to) - Math.max(one.from, other.from) >=
                  1 &&
                Math.abs(one.at - other.at) <
                  (laneWidth(one.lane) + laneWidth(other.lane)) / 2
              ) {
                wrong.push(`${one.lane} on ${other.lane} at ${one.at}`);
              }
            }
          });
        }

        expect(wrong, where).toEqual([]);
      }
    }

    // The sweep has to reach Outside both ways, and lines to it. A name
    // that wraps makes its tile taller, so Outside stands beside the house
    // a little less often than it did.
    expect(besideSeen).toBeGreaterThan(120);
    expect(underSeen).toBeGreaterThan(1000);
    expect(acrossSeen).toBeGreaterThan(10_000);
    expect(wrappedSeen).toBeGreaterThan(1000);
  }, 120_000);
});

describe("the lines of the house, with nothing marked outside", () => {
  /**
   * Every recorded whole home, nothing in it marked outside, laid out as
   * the page does: every line, every trunk and the size of the picture, as
   * the lens drew them before Outside stood apart. The digest is of the
   * lens as it was, laid out without asking for Outside.
   */
  it("are drawn exactly as before", () => {
    const CASES = loadCases();
    const hash = createHash("sha1");
    const keys = Object.keys(CASES.cases)
      .filter(
        (key) =>
          CASES.cases[key]!.scope.kind === "home" &&
          CASES.cases[key]!.answer !== null,
      )
      .sort();
    for (const key of keys) {
      const { answer, ...recorded } = CASES.cases[key]!;
      const overview = structuredClone(CASES.overviews[recorded.overview]!);
      for (const area of overview.areas) {
        area.outside = false;
        area.outside_from = null;
      }
      for (const floor of overview.floors) {
        floor.outside = false;
      }
      const home = readHome(overview);
      const connections = connectionsFromAnswer(answer!, home, overview);
      for (const width of [320, 390, 844, 1184, 2000]) {
        const { picture } = draw(home, connections, width);
        hash.update(
          JSON.stringify([
            key,
            width,
            picture.width,
            picture.height,
            picture.lines.map((line) => [
              line.line.key,
              line.d,
              line.end,
              line.trunk,
            ]),
            picture.trunks.map((trunk) => [trunk.key, trunk.d, trunk.lines]),
          ]),
        );
      }
    }

    expect(hash.digest("hex")).toBe("6a7fc587c486ae6a844682ad644d2710d5f734cc");
  });
});
