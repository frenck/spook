/**
 * The Connections lens on the whole home: where it draws, and what it says.
 * What the backend answers for each home is in its cases, see
 * `connections-cases.ts`.
 */
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type { XrayLinks } from "@spook/shared/websocket/xray-links";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import {
  countWidth,
  layoutHome,
  nameHeight,
  readHome,
  type DrawnArea,
} from "../src/xray";
import {
  nodeOn,
  type ConnectedDevice,
  type Connections,
  type HomeLine,
  type ConnectionNode,
  type Protocol,
} from "../src/xray-connections";
import { TUBE, widthOf } from "../src/xray-connections-drawing";
import {
  connectionSizes,
  ICON,
  curve,
  exitOffsets,
  laneOffsets,
  lineWords,
  placeConnections,
  runsOf,
} from "../src/xray-connections-layout";
import {
  ageSentence,
  oldestWords,
  weakSentence,
  withNames,
} from "../src/xray-connections-words";
import { layoutLook } from "../src/xray-look-layout";
import { recordedConnections } from "./connections-cases";
import { xrayOverview } from "./home-assistant";
import { pointsOf } from "./xray-hits-at";

const TWO_HOURS_AGO = { at: "2026-12-05T10:00:00Z", exact: true };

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
  measured: TWO_HOURS_AGO,
  to_home: false,
  sleeps: false,
  route_for: null,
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
 * A kitchen with a coordinator, a plug that passes others on, a sensor
 * behind the plug, and a lamp nothing reads. A hallway with a bridge and a
 * bulb behind it.
 */
const home = (devices: XrayDevice[] = []) => {
  const all = [
    device("coordinator", { kind: "hub" }),
    device("plug"),
    device("sensor", { domain: "binary_sensor" }),
    device("lamp", { integration: "wled" }),
    device("bridge", { kind: "hub", integration: "hue" }),
    device("bulb", { integration: "hue", hub: "bridge" }),
    ...devices,
  ];
  const overview = xrayOverview({
    floors: [
      {
        id: "down",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        position: 0,
        areas: ["kitchen", "hallway"],
      },
    ],
    areas: [
      {
        id: "kitchen",
        name: "Kitchen",
        floor: "down",
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["coordinator", "plug", "sensor", "lamp"],
      },
      {
        id: "hallway",
        name: "Hallway",
        floor: "down",
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["bridge", "bulb", ...devices.map((each) => each.id)],
      },
    ],
    devices: all,
  });
  return { overview, home: readHome(overview) };
};

const answer = (overrides: Partial<XrayLinks> = {}): XrayLinks => ({
  links: [
    link("plug", "coordinator", { to_home: true }),
    link("sensor", "plug", { known_from: "child", sleeps: true }),
  ],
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
  ],
  ...overrides,
});

describe("drawing the whole home", () => {
  it("puts each network's devices in a run, who passes others on first", () => {
    const { overview, home: drawn } = home();
    const connections = recordedConnections(drawn, overview, answer());
    const kitchen = drawn.floors[0]!.areas.find(
      (area) => area.id === "kitchen",
    )!;

    expect(
      runsOf(kitchen.devices, connections).map((run) => [
        run.way,
        run.devices.map((each) => each.id),
      ]),
    ).toEqual([
      ["zigbee", ["coordinator", "plug", "sensor"]],
      ["unread", ["lamp"]],
    ]);
  });

  it("keeps every tile where Rooms has it, only taller", () => {
    const { overview, home: drawn } = home();
    const connections = recordedConnections(drawn, overview, answer());
    const rooms = layoutHome(drawn, () => undefined);
    const lens = layoutHome(
      drawn,
      () => undefined,
      connectionSizes(connections, drawn.noRoom),
    );

    expect(
      lens.tiles.map((tile) => [tile.area.id, tile.x, tile.width]),
    ).toEqual(rooms.tiles.map((tile) => [tile.area.id, tile.x, tile.width]));
    lens.tiles.forEach((tile, index) =>
      expect(tile.height).toBeGreaterThanOrEqual(rooms.tiles[index]!.height),
    );
  });

  it("draws every line from icon to icon", () => {
    const { overview, home: drawn } = home();
    const connections = recordedConnections(drawn, overview, answer());
    const layout = layoutHome(
      drawn,
      () => undefined,
      connectionSizes(connections, drawn.noRoom),
    );
    const picture = placeConnections(layout, connections, drawn.noRoom);
    const at = (id: string) =>
      picture.icons.find((icon) => icon.device.id === id)!;

    expect(picture.icons).toHaveLength(6);
    expect(picture.lines).toHaveLength(connections.lines.length);
    const backbone = picture.lines.find((placed) => placed.line.backbone)!;
    expect(backbone.line.from).toBe("plug");
    expect(backbone.d).toBe(
      curve(
        [at("plug").x, at("plug").y],
        [at("coordinator").x, at("coordinator").y],
      ),
    );
  });
});

describe("a long room name on the whole home", () => {
  // A name too long for its tile on a phone, once with spaces and once as
  // one long word: it wraps, the way Rooms wraps it.
  it.each([
    "Kitchen with the big table, the pantry and the door to the garden",
    "Küchenbewegungsmelderschranktreppenhausgartentür",
  ])("wraps %s, its icons and lines under it", (name) => {
    const { overview, home: short } = home();
    // The backend's answer is by id: the name is only the page's.
    const connections = recordedConnections(short, overview, answer());
    const renamed = structuredClone(overview);
    renamed.areas.find((area) => area.id === "kitchen")!.name = name;
    const long = readHome(renamed);
    const draw = (drawn: typeof long) => {
      const layout = layoutLook(
        drawn,
        connectionSizes(connections, drawn.noRoom),
        390,
        () => true,
      );
      return {
        layout,
        picture: placeConnections(layout, connections, drawn.noRoom, {
          under: true,
        }),
      };
    };
    const before = draw(short);
    const { layout, picture } = draw(long);
    const kitchenOf = (drawn: typeof layout) =>
      drawn.tiles.find((tile) => tile.area.id === "kitchen")!;
    const tile = kitchenOf(layout);
    const named = nameHeight(
      tile.area,
      tile.width,
      countWidth(tile.area.devices.length),
    );
    expect(named).toBeGreaterThan(20);

    // Taller by the lines the name takes more, as wide as it was.
    const sizes = connectionSizes(connections, long.noRoom);
    const shortKitchen = kitchenOf(before.layout);
    expect(tile.width).toBe(shortKitchen.width);
    expect(
      sizes.tile(tile.area, tile.width, undefined) -
        sizes.tile(shortKitchen.area, tile.width, undefined),
    ).toBe(named - 20);
    expect(tile.height).toBeGreaterThan(shortKitchen.height);

    // The first row of icons under the last line of the name.
    const nameBottom = tile.y + 11 + named;
    const kitchen = new Set(tile.area.devices.map((device) => device.id));
    const icons = picture.icons.filter((icon) => kitchen.has(icon.device.id));
    expect(icons.length).toBeGreaterThan(0);
    for (const icon of icons) {
      expect(icon.y - ICON / 2).toBeGreaterThan(nameBottom);
    }

    // The words no line may run through hold all of the name, and no line
    // runs through it.
    const words = lineWords(layout, picture.corner, picture.nodes).find(
      (box) => box.x === tile.x && box.y === tile.y,
    )!;
    expect(words.y + words.height).toBeGreaterThanOrEqual(nameBottom);
    const nameBox = {
      x: tile.x + 12,
      y: tile.y + 11,
      width: tile.width - 24,
      height: named,
    };
    for (const placed of [...picture.lines, ...picture.trunks]) {
      for (const [x, y] of pointsOf(placed.d)) {
        expect(
          x > nameBox.x &&
            x < nameBox.x + nameBox.width &&
            y > nameBox.y &&
            y < nameBox.y + nameBox.height,
          `${placed.d} through the name`,
        ).toBe(false);
      }
    }
  });
});

describe("saying it", () => {
  const t = (key: string, values?: Record<string, unknown>) =>
    key === "row"
      ? `${String(values?.device)} only just reaches ${String(values?.to)}.`
      : key;

  it("marks the names in a sentence, wherever the language puts them", () => {
    expect(
      withNames(t, "row", { device: "Shed plug", to: "Kitchen plug" }),
    ).toEqual([
      { text: "Shed plug", name: true },
      { text: " only just reaches ", name: false },
      { text: "Kitchen plug", name: true },
      { text: ".", name: false },
    ]);
  });

  it("says a try that broke where nobody knows apart from one that does", () => {
    const way = {
      key: "tried:radiator",
      protocol: "zwave" as const,
      device: { id: "radiator", name: "Radiator" },
      area: undefined,
      to: undefined,
      toHome: false,
      strength: "none" as const,
      measured: TWO_HOURS_AGO,
      kind: "tried" as const,
      brokeAt: undefined,
    };
    const keys = (parts: { text: string }[]) =>
      parts.map((part) => part.text).join("");

    expect(keys(weakSentence(way, (key) => key))).toBe(
      "xray.connections.weak_row.tried_unknown",
    );
    expect(keys(weakSentence({ ...way, brokeAt: "Lock" }, (key) => key))).toBe(
      "xray.connections.weak_row.tried_at",
    );
  });

  it("says a Wi-Fi signal the way round it is measured", () => {
    // How well the device hears its access point, not how well Home
    // Assistant hears the device.
    const way = {
      key: "signal:matter-entry:7",
      protocol: "wifi" as const,
      device: { id: "socket", name: "Socket" },
      area: undefined,
      to: undefined,
      toHome: false,
      strength: "weak" as const,
      measured: TWO_HOURS_AGO,
      kind: "signal" as const,
      brokeAt: undefined,
    };
    const keys = (parts: { text: string }[]) =>
      parts.map((part) => part.text).join("");

    expect(keys(weakSentence(way, (key) => key))).toBe(
      "xray.connections.weak_row.signal_wifi",
    );
    expect(keys(weakSentence({ ...way, strength: "none" }, (key) => key))).toBe(
      "xray.connections.weak_row.signal_wifi_none",
    );
  });

  it("says a weak hop to Home Assistant itself", () => {
    const way = {
      key: "hop",
      protocol: "zigbee" as const,
      device: { id: "plug", name: "Plug" },
      area: undefined,
      to: undefined,
      toHome: true,
      strength: "weak" as const,
      measured: TWO_HOURS_AGO,
      kind: "link" as const,
      brokeAt: undefined,
    };
    const keys = (parts: { text: string }[]) =>
      parts.map((part) => part.text).join("");

    expect(keys(weakSentence(way, (key) => key))).toBe(
      "xray.connections.weak_row.link_home",
    );
    expect(keys(weakSentence({ ...way, strength: "none" }, (key) => key))).toBe(
      "xray.connections.weak_row.link_home_none",
    );
  });

  it("says a weak hop of a node without a device on the way of a device", () => {
    const way = {
      key: "hop",
      protocol: "zwave" as const,
      device: { id: "sensor", name: "Sensor" },
      area: undefined,
      to: "Stick",
      toHome: true,
      via: "Node 7",
      strength: "weak" as const,
      measured: TWO_HOURS_AGO,
      kind: "link" as const,
      brokeAt: undefined,
    };
    const keys = (parts: { text: string }[]) =>
      parts.map((part) => part.text).join("");

    expect(keys(weakSentence(way, (key) => key))).toBe(
      "xray.connections.weak_row.passes",
    );
    expect(keys(weakSentence({ ...way, strength: "none" }, (key) => key))).toBe(
      "xray.connections.weak_row.passes_none",
    );
    expect(keys(weakSentence({ ...way, to: undefined }, (key) => key))).toBe(
      "xray.connections.weak_row.passes_home",
    );
    expect(
      keys(
        weakSentence({ ...way, to: undefined, toHome: false }, (key) => key),
      ),
    ).toBe("xray.connections.weak_row.passes_unnamed");
    // Hardly is worse than only just, also without a name to reach.
    expect(
      keys(
        weakSentence({ ...way, to: undefined, strength: "none" }, (key) => key),
      ),
    ).toBe("xray.connections.weak_row.passes_home_none");
    expect(
      keys(
        weakSentence(
          { ...way, to: undefined, toHome: false, strength: "none" },
          (key) => key,
        ),
      ),
    ).toBe("xray.connections.weak_row.passes_unnamed_none");
  });

  it("says the signal a box measures is between the box and the device", () => {
    // An Overkiz box does not say who hears whom: either way round.
    const way = {
      key: "signal:overkiz-entry:blinds",
      protocol: "io_homecontrol" as const,
      device: { id: "blinds", name: "Blinds" },
      area: undefined,
      to: "TaHoma",
      toHome: false,
      strength: "weak" as const,
      measured: TWO_HOURS_AGO,
      kind: "signal" as const,
      brokeAt: undefined,
      box: true,
    };
    const keys = (parts: { text: string }[]) =>
      parts.map((part) => part.text).join("");

    expect(keys(weakSentence(way, (key) => key))).toBe(
      "xray.connections.weak_row.signal_between",
    );
    expect(keys(weakSentence({ ...way, strength: "none" }, (key) => key))).toBe(
      "xray.connections.weak_row.signal_between_none",
    );
  });
});

describe("how old a reading is", () => {
  const now = new Date("2026-12-05T12:00:00Z");
  const t = (key: string, values?: Record<string, unknown>) =>
    values ? `${key} ${JSON.stringify(values)}` : key;
  const oldest = (at: string, exact: boolean) =>
    oldestWords({ protocol: "zigbee", measured: { at, exact } }, "en", now, t);

  it("says at least a moment ago, never at least now", () => {
    // A network that has not been heard since Home Assistant started: the
    // reading is at least as old as the start, a few seconds ago.
    const justStarted = { at: "2026-12-05T11:59:30Z", exact: false };

    expect(ageSentence(justStarted, "en", now, t)).toBe(
      "xray.focus.route.age.at_least_moment",
    );
    expect(oldest(justStarted.at, false)).toBe(
      'xray.connections.oldest.at_least_moment {"network":"xray.connections.protocols.zigbee"}',
    );
  });

  it("says now when the moment is exact, and the minutes once there are", () => {
    expect(
      ageSentence({ at: "2026-12-05T11:59:30Z", exact: true }, "en", now, t),
    ).toBe('xray.focus.route.age.exact {"when":"now"}');
    expect(
      ageSentence({ at: "2026-12-05T11:59:00Z", exact: false }, "en", now, t),
    ).toBe('xray.focus.route.age.at_least {"when":"1 minute ago"}');
    expect(oldest("2026-12-05T11:50:00Z", false)).toBe(
      'xray.connections.oldest.at_least {"when":"10 minutes ago","network":"xray.connections.protocols.zigbee"}',
    );
  });
});

describe("the place of nodes without a device on the whole home", () => {
  const thread = (
    from: string | null,
    to: string | null,
    overrides: Partial<XrayRealLink> = {},
  ) =>
    link(from, to, {
      protocol: "thread",
      source: "matter",
      entry_id: "matter-entry",
      known_from: "hearing",
      ...overrides,
    });

  const draw = (links: XrayRealLink[], { noRoom = false } = {}) => {
    const { overview } = home([
      device("router", { integration: "matter" }),
      device("lock", { integration: "matter", domain: "lock" }),
    ]);
    if (noRoom) {
      // In no area: No room yet.
      overview.devices.push(device("socket"));
      overview.no_room = ["socket"];
    }
    const drawn = readHome(overview);
    const connections = recordedConnections(drawn, overview, answer({ links }));
    const layout = layoutHome(
      drawn,
      () => undefined,
      connectionSizes(connections, drawn.noRoom),
    );
    return {
      layout,
      picture: placeConnections(layout, connections, drawn.noRoom),
    };
  };

  it("puts them beside the house, and ends their lines at them", () => {
    const { layout, picture } = draw([
      thread("lock", "router", { known_from: "child" }),
      thread("router", null, {
        to_node: "br-1",
        to_name: "Kitchen border router",
        to_home: true,
      }),
    ]);
    const box = picture.nodes!.box;
    const [placed] = picture.nodes!.icons;
    const router = picture.icons.find((icon) => icon.device.id === "router")!;

    // Clear of everything the house draws, and the picture grows to hold it.
    expect(box.x).toBeGreaterThanOrEqual(layout.width - 20);
    expect(picture.width).toBeGreaterThanOrEqual(box.x + box.width);
    expect(picture.height).toBeGreaterThanOrEqual(box.y + box.height);
    expect(placed!.node.name).toBe("Kitchen border router");
    expect(placed!.y).toBeGreaterThan(box.y);
    expect(placed!.y).toBeLessThan(box.y + box.height);

    const line = picture.lines.find((each) => each.line.node)!;
    expect(line.d).toBe(curve([router.x, router.y], [placed!.x, placed!.y]));
  });

  const toRouter = (name: string) => [
    thread("lock", "router", { known_from: "child" }),
    thread("router", null, { to_node: "br-1", to_name: name, to_home: true }),
  ];

  it("stands nearest the house, with No room yet beyond it", () => {
    const { layout, picture } = draw(toRouter("Kitchen border router"), {
      noRoom: true,
    });
    const box = picture.nodes!.box;

    // Where No room yet stood: a line to the box crosses no other box.
    expect(box.x).toBe(layout.corner!.x);
    expect(box.y).toBe(layout.corner!.y);
    expect(picture.corner!.x).toBeGreaterThanOrEqual(box.x + box.width);
    expect(picture.corner!.y).toBe(layout.corner!.y);
    expect(picture.width).toBeGreaterThanOrEqual(
      picture.corner!.x + picture.corner!.width,
    );
    // The devices in no room yet move along with it.
    const socket = picture.icons.find((icon) => icon.device.id === "socket")!;
    expect(socket.x).toBeGreaterThan(picture.corner!.x);
  });

  it("leaves No room yet where it is without such nodes", () => {
    const { layout, picture } = draw([], { noRoom: true });

    expect(picture.corner).toEqual(layout.corner);
  });

  it("grows wider for a long name, and lets a longer one wrap, never cut", () => {
    const short = draw(toRouter("Kitchen border router")).picture.nodes!;
    const long = draw(toRouter("Living room border router")).picture.nodes!;
    const longest = draw(
      toRouter(
        "The border router in the cupboard under the stairs, next to the meter",
      ),
    ).picture.nodes!;

    expect(long.box.width).toBeGreaterThan(short.box.width);
    expect(longest.box.width).toBe(320);
    expect(short.icons[0]!.height).toBe(long.icons[0]!.height);
    // Its row grows for the lines its name wraps to, and so does the box.
    expect(longest.icons[0]!.height).toBeGreaterThan(short.icons[0]!.height);
    expect(longest.box.height - short.box.height).toBe(
      longest.icons[0]!.height - short.icons[0]!.height,
    );
  });

  it("wraps a name at its words, a line for each word that does not fit", () => {
    const gateway = "UpstairsNetworkGateway";
    const { nodes } = draw(
      toRouter([gateway, gateway, gateway, gateway].join(" ")),
    ).picture;

    // Two do not fit on one line of the widest box: four lines.
    expect(nodes!.icons[0]!.height).toBe(32 + 3 * 16);
  });

  it("gives a name in capitals the room its wider letters take", () => {
    // As many letters as fit one line of small ones: in capitals, two.
    const { nodes } = draw(
      toRouter("WAREHOUSE MAIN GATEWAY WEST WING"),
    ).picture;

    expect(nodes!.icons[0]!.height).toBe(32 + 16);
  });

  it("gives a name in Chinese, Japanese or Korean a full square a sign", () => {
    // Twenty-two signs fit one line of small letters: these take two.
    const { nodes } = draw(
      toRouter("二階の廊下にあるスレッドボーダールーターです"),
    ).picture;

    expect(nodes!.icons[0]!.height).toBe(32 + 16);
  });

  it("draws no box, and the house as it is, without such nodes", () => {
    const { layout, picture } = draw([]);

    expect(picture.nodes).toBeUndefined();
    expect(picture.width).toBe(layout.width);
    expect(picture.height).toBe(layout.height);
  });
});

describe("a node with one network chosen", () => {
  const box: ConnectionNode = {
    key: '["fritz-entry","Box"]',
    protocol: "wifi",
    name: "Box",
    home: false,
  };
  const line = (protocol: Protocol, from: string): HomeLine => ({
    key: `${protocol}:${from}`,
    protocol,
    from,
    to: undefined,
    node: box.key,
    strength: null,
    strengthByWord: false,
    probably: false,
    throughHub: false,
    status: undefined,
    unreachableBy: undefined,
    statusLast: false,
    backbone: true,
  });

  it("stays when a line on that network ends at it", () => {
    // A FRITZ! with a repeater on its Wi-Fi and an access point on its
    // cable goes under Wi-Fi: the cable line ends at it all the same.
    const lines = [line("wifi", "repeater"), line("wired", "ap")];

    expect(nodeOn(box, lines, "wired")).toBe(true);
    expect(nodeOn(box, lines, "wifi")).toBe(true);
  });

  it("fades when none of its lines is on that network", () => {
    expect(nodeOn(box, [line("wifi", "repeater")], "wired")).toBe(false);
    expect(nodeOn(box, [], "zigbee")).toBe(false);
  });

  it("stays on its own network without a line", () => {
    expect(nodeOn(box, [], "wifi")).toBe(true);
  });
});

describe("a room of devices behind a hub upstairs", () => {
  /**
   * A bridge alone upstairs, and a living room of ten bulbs behind it
   * downstairs: wide enough that the bulbs on its left are nearer one wall
   * and the bulbs on its right nearer the other.
   */
  const bulbs = Array.from({ length: 10 }, (_, index) => `bulb_${index}`);
  const overview = xrayOverview({
    floors: [
      {
        id: "up",
        name: "Upstairs",
        level: 1,
        icon: null,
        outside: false,
        position: 0,
        areas: ["attic"],
      },
      {
        id: "down",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        position: 1,
        areas: ["living"],
      },
    ],
    areas: [
      {
        id: "attic",
        name: "Attic",
        floor: "up",
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["bridge"],
      },
      {
        id: "living",
        name: "Living room",
        floor: "down",
        icon: null,
        outside: false,
        outside_from: null,
        devices: bulbs,
      },
    ],
    devices: [
      device("bridge", { kind: "hub", integration: "hue" }),
      ...bulbs.map((id) => device(id, { integration: "hue", hub: "bridge" })),
    ],
  });
  const drawn = readHome(overview);

  const connected = (id: string, way: ConnectedDevice["way"]) =>
    ({
      id,
      name: id,
      kind: way === "hub" ? "device" : "hub",
      domain: "light",
      device_class: null,
      way,
      hub: way === "hub" ? "bridge" : undefined,
      passesOn: false,
      strength: undefined,
    }) as ConnectedDevice;
  const connections = {
    devices: new Map([
      ["bridge", connected("bridge", "unread")],
      ...bulbs.map((id) => [id, connected(id, "hub")] as const),
    ]),
    lines: bulbs.map((id): HomeLine => ({
      key: `hub:${id}`,
      protocol: "hub",
      from: id,
      to: "bridge",
      strength: null,
      strengthByWord: false,
      probably: false,
      throughHub: true,
      status: undefined,
      unreachableBy: undefined,
      statusLast: false,
      backbone: false,
    })),
    nodes: [],
    protocols: [],
    hidden: [],
    reachOnly: [],
    listenOnly: [],
    weak: [],
    oldest: undefined,
    nothing: true,
  } as unknown as Connections;

  /** The last point of a path. */
  const lastPoint = (d: string) =>
    (d.match(/-?\d+(\.\d+)?/g) ?? []).slice(-2).join(",");
  /** The first point of a path. */
  const firstPoint = (d: string) =>
    (d.match(/-?\d+(\.\d+)?/g) ?? []).slice(0, 2).join(",");

  it.each([390, 768, 1100, 1440])(
    "joins every bulb to the one trunk where it starts, %s wide",
    (width) => {
      const layout = layoutLook(
        drawn,
        connectionSizes(connections, drawn.noRoom),
        width,
        (area: DrawnArea) => area.devices.length > 0,
      );
      const picture = placeConnections(layout, connections, drawn.noRoom, {
        under: true,
      });

      // Every bulb, once: none dropped on the way.
      const keys = bulbs.map((id) => `hub:${id}`).sort();
      expect(picture.lines.map((placed) => placed.line.key).sort()).toEqual(
        keys,
      );
      expect(picture.lines.every((placed) => placed.trunk)).toBe(true);
      expect(picture.trunks).toHaveLength(1);
      expect([...picture.trunks[0]!.lines].sort()).toEqual(keys);
      const start = firstPoint(picture.trunks[0]!.d);
      const ends = new Set(picture.lines.map((line) => lastPoint(line.d)));
      expect([...ends]).toEqual([start]);
    },
  );

  it.each([390, 768, 1100, 1440])(
    "joins the bulbs of No room yet to the trunk where they come down, %s wide",
    (width) => {
      const moved = structuredClone(overview);
      moved.no_room = [...bulbs];
      moved.areas.find((area) => area.id === "living")!.devices = [];
      const home = readHome(moved);
      const layout = layoutLook(
        home,
        connectionSizes(connections, home.noRoom),
        width,
        (area: DrawnArea) => area.devices.length > 0,
      );
      const picture = placeConnections(layout, connections, home.noRoom, {
        under: true,
      });

      expect(picture.corner).toBeDefined();
      expect(picture.lines).toHaveLength(bulbs.length);
      const start = firstPoint(picture.trunks[0]!.d);
      for (const placed of picture.lines) {
        const numbers = placed.d.match(/-?\d+(\.\d+)?/g)!.map(Number);
        const [beforeX, , lastX] = numbers.slice(-4);
        // Down into the gap, never back right under the corner: no part
        // of it is drawn twice, as its own and as the trunk.
        expect(lastX, placed.line.key).toBe(beforeX);
        expect(lastPoint(placed.d)).toBe(start);
      }
    },
  );
});

describe("the lanes in a gap and along a wall", () => {
  const drawnWide = (lane: string) =>
    lane.startsWith("hub:") ? TUBE : widthOf("strong");

  it.each([
    // The big home: every network, and four of them with lines to a hub.
    [
      "zigbee",
      "hub:zigbee",
      "zwave",
      "hub:zwave",
      "thread",
      "bluetooth",
      "hub:io_homecontrol",
      "wifi",
      "wired",
      "hub:hub",
    ],
    // A Hue Bridge and an Overkiz box, nothing else: two tubes side by side.
    ["hub:io_homecontrol", "hub:hub"],
    ["zigbee", "hub:zigbee"],
  ])("lays no line on its neighbour: %j", (...lanes) => {
    const offsets = laneOffsets(lanes);
    for (let index = 1; index < lanes.length; index++) {
      const apart =
        offsets.get(lanes[index]!)! - offsets.get(lanes[index - 1]!)!;

      expect(apart, lanes[index]).toBeGreaterThan(
        (drawnWide(lanes[index - 1]!) + drawnWide(lanes[index]!)) / 2,
      );
    }
  });
});

describe("the lanes out of an icon", () => {
  const every = [
    "zigbee",
    "zwave",
    "thread",
    "bluetooth",
    "io_homecontrol",
    "wifi",
    "wired",
    "hub",
  ].flatMap((protocol) => [protocol, `hub:${protocol}`]);

  it.each([2, 7, 10, 12, every.length])(
    "starts even the outer tube on its own icon: %d lanes",
    (count) => {
      const offsets = [...exitOffsets(every.slice(0, count)).values()];

      expect(Math.max(...offsets.map(Math.abs)) + TUBE / 2).toBeLessThanOrEqual(
        ICON / 2,
      );
    },
  );
});

describe("No room yet under the areas on no floor", () => {
  it("keeps the gap a row keeps, for the lines that run in it", () => {
    const area = (id: string, floor: string | null, devices: string[]) => ({
      id,
      name: id,
      floor,
      icon: null,
      outside: false,
      outside_from: null,
      devices,
    });
    const overview = xrayOverview({
      floors: [
        {
          id: "down",
          name: "Ground floor",
          level: 0,
          icon: null,
          outside: false,
          position: 0,
          areas: ["kitchen"],
        },
      ],
      areas: [
        area("kitchen", "down", ["lamp"]),
        area("shed", null, ["mower"]),
        area("garden", null, ["pump"]),
      ],
      devices: [
        device("lamp"),
        device("mower"),
        device("pump"),
        device("stick"),
      ],
    });
    overview.no_room = ["stick"];
    const drawn = readHome(overview);
    const rowGap = 40;

    const layout = layoutLook(
      drawn,
      { tile: () => 100, corner: () => 80, rowGap, gutter: 0 },
      390,
      () => true,
    );
    const loose = layout.tiles.filter((tile) =>
      ["shed", "garden"].includes(tile.area.id),
    );
    const bottom = Math.max(...loose.map((tile) => tile.y + tile.height));

    // On a phone it does not fit beside them: under them, a row's gap on.
    expect(layout.corner!.x).toBe(Math.min(...loose.map((tile) => tile.x)));
    expect(layout.corner!.y).toBeGreaterThanOrEqual(bottom + rowGap);
  });
});
