/** The Connections lens on the whole home: what it reads, and where it draws. */
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type { XrayLinks, XraySignal } from "@spook/shared/websocket/xray-links";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { layoutHome, readHome } from "../src/xray";
import { cutConnections } from "../src/xray-connections-floor";
import {
  type Connections,
  isWeak,
  readConnections,
  weaker,
  weakest,
} from "../src/xray-connections";
import {
  connectionSizes,
  curve,
  placeConnections,
  runsOf,
} from "../src/xray-connections-layout";
import { weakSentence, withNames } from "../src/xray-connections-words";
import { xrayOverview } from "./home-assistant";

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

const signal = (
  device: string,
  overrides: Partial<XraySignal> = {},
): XraySignal => ({
  device,
  node: device,
  protocol: "zigbee",
  source: "mqtt",
  entry_id: "mqtt-entry",
  strength: "strong",
  value: 120,
  unit: "lqi",
  rssi: null,
  measured: TWO_HOURS_AGO,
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
        areas: ["kitchen", "hallway"],
      },
    ],
    areas: [
      {
        id: "kitchen",
        name: "Kitchen",
        floor: "down",
        icon: null,
        devices: ["coordinator", "plug", "sensor", "lamp"],
      },
      {
        id: "hallway",
        name: "Hallway",
        floor: "down",
        icon: null,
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

describe("the weakest of a hop, the same as the tools of AI agents", () => {
  // `test_a_weak_hop_once_with_whose_routes_cross_it` in
  // `tests/ectoplasms/homeassistant/tools/test_xray_links_zwave.py`: a hop
  // on two routes is one line, at the weakest reading.
  it("gives a hop on two routes once, at its weakest", () => {
    const own = link("light", "stick", {
      protocol: "zwave",
      route_for: "light",
      from_node: "light",
      to_node: "stick",
      strength: "weak",
      value: -90,
    });
    const crossing = { ...own, route_for: "sensor", value: -80 };

    expect(weakest([crossing, own])).toEqual([own]);
  });

  // `test_a_route_that_failed_comes_first` in
  // `tests/ectoplasms/homeassistant/tools/test_xray_links_zwave.py`.
  it("puts the hop a try broke at before the weak ones", () => {
    const weak = link("light", "stick", { strength: "weak", value: -90 });
    const broke = link("sensor", "lock", {
      uses: false,
      known_from: "tried",
      strength: "none",
      value: null,
      route_for: "sensor",
    });

    expect(weakest([weak, broke])).toEqual([broke, weak]);
  });

  // `test_a_hop_tried_and_broken_comes_before_a_route_at_none` in
  // `tests/ectoplasms/homeassistant/tools/test_xray_links_zwave.py`.
  it("puts a try that broke before a route heard at none", () => {
    const route = link(null, null, {
      from_node: "a",
      strength: "none",
      value: 0,
    });
    const tried = link(null, null, {
      from_node: "b",
      uses: false,
      known_from: "tried",
      strength: "none",
      value: null,
      route_for: "b",
    });

    expect(weakest([route, tried])).toEqual([tried, route]);
  });

  it("leaves out what only hears, and what is strong or not read", () => {
    expect(
      weakest([
        link("a", "b", {
          uses: false,
          known_from: "hearing",
          strength: "weak",
        }),
        link("c", "d", { strength: "medium" }),
        link("e", "f", { strength: null }),
      ]),
    ).toEqual([]);
  });

  it("takes the weaker word, and a reading over none at all", () => {
    expect(weaker("strong", "weak")).toBe("weak");
    expect(weaker("none", "medium")).toBe("none");
    expect(weaker(null, "strong")).toBe("strong");
    expect(weaker(null, null)).toBeNull();
  });
});

describe("reading the whole home", () => {
  it("gives each device the network it talks over, and who passes others on", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(drawn, overview, answer());

    expect(connections.devices.get("plug")).toMatchObject({
      way: "zigbee",
      passesOn: true,
      strength: "strong",
    });
    expect(connections.devices.get("coordinator")).toMatchObject({
      way: "zigbee",
      passesOn: true,
      strength: undefined,
    });
    expect(connections.devices.get("sensor")).toMatchObject({
      way: "zigbee",
      passesOn: false,
      sleeps: true,
    });
  });

  it("draws nothing it does not know: plain for nothing read, behind a hub for a bridge", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(drawn, overview, answer());

    expect(connections.devices.get("lamp")).toMatchObject({
      way: "unread",
      strength: undefined,
    });
    expect(connections.devices.get("bulb")).toMatchObject({
      way: "hub",
      hub: "bridge",
    });
    expect(connections.hidden).toEqual([
      { id: "bridge", name: "bridge", devices: 1 },
    ]);
  });

  it("draws a thing behind the hub its twin hangs on", () => {
    // The bulb in Home Assistant twice: by Matter, which says nothing of
    // it here, and by the Hue bridge it hangs on.
    const { overview, home: drawn } = home([
      device("matter-bulb", { integration: "matter" }),
      device("hue-bulb", {
        integration: "hue",
        hub: "bridge",
        twin_of: "matter-bulb",
      }),
    ]);
    const connections = readConnections(drawn, overview, answer());

    expect(connections.devices.get("matter-bulb")).toMatchObject({
      way: "hub",
      hub: "bridge",
    });
  });

  it("gives a device of a network that could not be read its network, without a strength", () => {
    const { overview, home: drawn } = home([
      device("remote", { integration: "zwave_js" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        sources: [
          ...answer().sources,
          {
            protocol: "zwave",
            integration: "zwave_js",
            entry_id: "zwave-entry",
            title: "Z-Wave JS",
            problem: "not_loaded",
            listen_only: [],
          },
        ],
      }),
    );

    expect(connections.devices.get("remote")).toMatchObject({
      way: "zwave",
      strength: undefined,
    });
    const zwave = connections.protocols.find(
      (each) => each.protocol === "zwave",
    );
    expect(zwave?.problems.map((source) => source.problem)).toEqual([
      "not_loaded",
    ]);
    expect(zwave?.measured).toBeUndefined();
  });

  it("never guesses a network from an integration that speaks more than one", () => {
    // MQTT carries Zigbee2MQTT, and much more that is no Zigbee at all.
    const { overview, home: drawn } = home([
      device("doorbell", { integration: "mqtt" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        sources: [
          ...answer().sources,
          {
            protocol: "zigbee",
            integration: "mqtt",
            entry_id: "mqtt-entry",
            title: "Zigbee2MQTT",
            problem: null,
            listen_only: [],
          },
        ],
      }),
    );

    expect(connections.devices.get("doorbell")?.way).toBe("unread");
  });

  it("keeps the weak signal of a twin whose other half has a route", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [link("plug", "coordinator", { to_home: true })],
        signals: [signal("plug", { node: "0x01", strength: "weak" })],
      }),
    );

    expect(connections.devices.get("plug")?.strength).toBe("weak");
  });

  it("fades a device that sleeps, also when only its parent hears it", () => {
    // A Thread child whose parent has no device: a link that only hears.
    const { overview, home: drawn } = home();
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("sensor", null, {
            protocol: "thread",
            known_from: "hearing",
            uses: false,
            sleeps: true,
          }),
        ],
      }),
    );

    expect(connections.devices.get("sensor")?.sleeps).toBe(true);
  });

  it("lists the weak signal of a twin whose other half has a weak row", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("plug", "coordinator", { to_home: true, strength: "weak" }),
        ],
        signals: [
          signal("plug", {
            protocol: "bluetooth",
            node: "aa:bb",
            strength: "none",
          }),
        ],
      }),
    );

    expect(connections.weak.map((way) => way.kind)).toEqual(["signal", "link"]);
  });

  it("gives a part the radio of the device it is part of", () => {
    const { overview, home: drawn } = home([
      device("socket", { integration: "matter", part_of: "plug" }),
    ]);
    const connections = readConnections(drawn, overview, answer());

    expect(connections.devices.get("socket")).toMatchObject({
      way: "zigbee",
      strength: "strong",
    });
  });

  it("keeps a failed try of a twin whose other half got there", () => {
    const { overview, home: drawn } = home([
      device("plug-bluetooth", { integration: "bluetooth", twin_of: "plug" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("plug-bluetooth", "coordinator", {
            protocol: "bluetooth",
            entry_id: "bluetooth-entry",
            to_home: true,
          }),
          link("plug", "coordinator", {
            protocol: "zwave",
            entry_id: "zwave-entry",
            uses: false,
            known_from: "tried",
            strength: "none",
          }),
        ],
      }),
    );

    expect(connections.devices.get("plug")).toMatchObject({
      strength: "none",
      tried: true,
    });
    expect(connections.weak.map((way) => [way.kind, way.device.id])).toEqual([
      ["tried", "plug"],
    ]);
  });

  it("says a twin's failed try did not get there, also when no hop says where", () => {
    const { overview, home: drawn } = home([
      device("plug-bluetooth", { integration: "bluetooth", twin_of: "plug" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("plug-bluetooth", "coordinator", {
            protocol: "bluetooth",
            entry_id: "bluetooth-entry",
            to_home: true,
          }),
          link("plug", "sensor", {
            protocol: "zwave",
            entry_id: "zwave-entry",
            uses: false,
            known_from: "tried",
            strength: null,
          }),
        ],
      }),
    );

    expect(connections.devices.get("plug")).toMatchObject({
      strength: "none",
      tried: true,
    });
  });

  it("gives a device behind a hub the network of the hub only when the hub is where it ends", () => {
    const { overview, home: drawn } = home([
      device("remote", { integration: "other", hub: "coordinator" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        signals: [signal("bridge", { protocol: "wifi", node: "bridge" })],
      }),
    );

    expect(connections.devices.get("remote")?.way).toBe("zigbee");
    expect(connections.devices.get("bulb")).toMatchObject({
      way: "hub",
      hub: "bridge",
    });
  });

  it("lists a weak hop of a node without a device, for who goes over it", () => {
    // A Z-Wave repeater Home Assistant has no device for: the sensor's
    // route goes over it, and its hop home is weak.
    const { overview, home: drawn } = home();
    const zwave = {
      protocol: "zwave",
      entry_id: "zwave-entry",
      route_for: "sensor",
      behind: ["sensor"],
    };
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("sensor", null, { ...zwave, to_node: "7" }),
          link(null, "coordinator", {
            ...zwave,
            from_node: "7",
            from_name: "Node 7",
            to_home: true,
            strength: "weak",
          }),
        ],
      }),
    );

    expect(connections.weak).toMatchObject([
      {
        kind: "link",
        device: { id: "sensor" },
        via: "Node 7",
        to: "coordinator",
        strength: "weak",
      },
    ]);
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

  it("lists the weak signal of a repeater on another node's route", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("sensor", "plug", { route_for: "sensor" }),
          link("plug", "coordinator", { route_for: "sensor", to_home: true }),
        ],
        signals: [signal("plug", { entry_id: "zha-entry", strength: "weak" })],
      }),
    );

    expect(connections.devices.get("plug")?.strength).toBe("weak");
    expect(
      connections.weak
        .filter((way) => way.kind === "signal")
        .map((way) => way.device.id),
    ).toEqual(["plug"]);
  });

  it("never lets a route of one network hide a signal of another with the same node", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("plug", "coordinator", {
            from_node: "7",
            entry_id: "upstairs",
            to_home: true,
          }),
        ],
        signals: [
          signal("plug", {
            node: "7",
            entry_id: "downstairs",
            strength: "weak",
          }),
          signal("sensor", {
            node: "7",
            entry_id: "downstairs",
            strength: "weak",
          }),
        ],
      }),
    );

    expect(connections.devices.get("plug")?.strength).toBe("weak");
    expect(
      connections.weak
        .filter((way) => way.kind === "signal")
        .map((way) => way.device.id)
        .sort(),
    ).toEqual(["plug", "sensor"]);
  });

  it("says a network that only has hops straight home tells routes", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(
      drawn,
      overview,
      answer({ links: [link("plug", "coordinator", { to_home: true })] }),
    );

    expect(
      connections.protocols.find((each) => each.protocol === "zigbee")?.routes,
    ).toBe(true);
  });

  it("draws the backbone: the way in of who passes others on, not of a leaf", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(drawn, overview, answer());

    expect(
      connections.backbones.map((each) => [each.from, each.to, each.strength]),
    ).toEqual([["plug", "coordinator", "strong"]]);
  });

  it("gives a hop two routes cross the weakest reading of it", () => {
    const { overview, home: drawn } = home([
      device("stick", { integration: "zwave_js", kind: "hub" }),
      device("repeater", { integration: "zwave_js" }),
      device("radiator", { integration: "zwave_js" }),
    ]);
    const zwave = { protocol: "zwave", entry_id: "zwave-entry" };
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("repeater", "stick", { ...zwave, route_for: "repeater" }),
          link("radiator", "repeater", {
            ...zwave,
            route_for: "radiator",
            strength: "medium",
          }),
          link("repeater", "stick", {
            ...zwave,
            route_for: "radiator",
            strength: "weak",
          }),
        ],
      }),
    );

    expect(
      connections.backbones.map((each) => [each.from, each.to, each.strength]),
    ).toEqual([["repeater", "stick", "weak"]]);
    // The repeater's own way in is its own hop, not the radiator's.
    expect(connections.devices.get("repeater")?.strength).toBe("strong");
  });

  it("draws no Bluetooth lines on the whole home, and marks the strength of the proxy in use", () => {
    const { overview, home: drawn } = home([
      device("proxy", { integration: "esphome" }),
      device("plant", { integration: "xiaomi_ble" }),
    ]);
    const bluetooth = {
      protocol: "bluetooth",
      known_from: "hearing",
      to_home: true,
    };
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("plant", "proxy", { ...bluetooth, strength: "weak" }),
          link("plant", "coordinator", {
            ...bluetooth,
            uses: false,
            strength: "strong",
          }),
        ],
      }),
    );

    expect(connections.backbones).toEqual([]);
    expect(connections.devices.get("plant")).toMatchObject({
      way: "bluetooth",
      strength: "weak",
    });
    expect(connections.devices.get("proxy")?.passesOn).toBe(true);
  });

  it("never calls a way in fine on half a reading", () => {
    // One thing, two ways in: twins drawn once, like a plug Zigbee and
    // Bluetooth both reach. One reader gives no reading of its hop.
    const { overview, home: drawn } = home();
    const twoWays = (zigbee: XrayRealLink["strength"]) =>
      readConnections(
        drawn,
        overview,
        answer({
          links: [
            link("plug", "coordinator", { strength: zigbee, to_home: true }),
            link("plug", null, {
              from_node: "AA:BB",
              to_node: "proxy",
              protocol: "bluetooth",
              known_from: "hearing",
              strength: "strong",
            }),
          ],
        }),
      ).devices.get("plug")?.strength;

    expect(twoWays(null)).toBeNull();
    // A weak reading still says more than none at all.
    expect(twoWays("weak")).toBe("weak");
    expect(twoWays("medium")).toBe("medium");
  });

  it("marks a device by its signal when the network gives no route", () => {
    const { overview, home: drawn } = home([
      device("switch", { integration: "mqtt" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({ links: [], signals: [signal("switch", { strength: "weak" })] }),
    );

    expect(connections.devices.get("switch")).toMatchObject({
      way: "zigbee",
      strength: "weak",
    });
    const zigbee = connections.protocols.find(
      (each) => each.protocol === "zigbee",
    );
    expect(zigbee).toMatchObject({ routes: false, weak: 1 });
  });

  it("gives the oldest reading of the whole home, with its network", () => {
    const { overview, home: drawn } = home([
      device("radiator", { integration: "zwave_js" }),
    ]);
    const old = { at: "2026-12-02T10:00:00Z", exact: false };
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          ...answer().links,
          link("radiator", null, {
            protocol: "zwave",
            entry_id: "zwave-entry",
            to_home: true,
            measured: old,
          }),
        ],
      }),
    );

    expect(connections.oldest).toEqual({ protocol: "zwave", measured: old });
  });

  it("never says an exact age when another network only says at least", () => {
    const { overview, home: drawn } = home([
      device("radiator", { integration: "zwave_js" }),
    ]);
    const newer = { at: "2026-12-05T11:00:00Z", exact: false };
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          ...answer().links,
          link("radiator", null, {
            protocol: "zwave",
            entry_id: "zwave-entry",
            to_home: true,
            measured: newer,
          }),
        ],
      }),
    );

    expect(connections.oldest).toEqual({
      protocol: "zigbee",
      measured: { at: TWO_HOURS_AGO.at, exact: false },
    });
  });

  it("knows no strength of a network whose readings say none", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("plug", "coordinator", { to_home: true, strength: null }),
          link("sensor", "plug", { known_from: "child", strength: null }),
        ],
      }),
    );

    expect(
      connections.protocols.find((each) => each.protocol === "zigbee"),
    ).toMatchObject({ weak: 0, rated: 0 });
  });

  it("draws a backbone hop only for who passes others on in that network", () => {
    // The plug is a Bluetooth proxy for the sensor, and a Zigbee leaf.
    const { overview, home: drawn } = home();
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("plug", "coordinator", { to_home: true }),
          link("sensor", "plug", {
            protocol: "bluetooth",
            entry_id: "bluetooth-entry",
          }),
        ],
      }),
    );

    expect(connections.backbones).toEqual([]);
  });

  it("names Home Assistant as where a weak hop ends, when nothing else does", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("plug", null, {
            to_home: true,
            to_name: null,
            strength: "weak",
          }),
        ],
      }),
    );

    expect(connections.weak[0]).toMatchObject({
      device: { id: "plug" },
      to: undefined,
      toHome: true,
    });
  });

  it("says nothing when no network has anything to say", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(
      drawn,
      overview,
      answer({ links: [], sources: [] }),
    );

    expect(connections.nothing).toBe(true);
    expect(connections.protocols).toEqual([]);
  });

  it("lists the weak ways in, a try that did not get there first", () => {
    const { overview, home: drawn } = home([
      device("radiator", { name: "Radiator", integration: "zwave_js" }),
      device("lock", { name: "Lock", integration: "zwave_js" }),
    ]);
    const zwave = { protocol: "zwave", entry_id: "zwave-entry" };
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("sensor", "plug", { strength: "weak" }),
          link("radiator", "lock", {
            ...zwave,
            uses: false,
            known_from: "tried",
            strength: "none",
            route_for: "radiator",
          }),
          link("lock", null, {
            ...zwave,
            uses: false,
            known_from: "tried",
            strength: "weak",
            route_for: "lock",
            to_home: true,
          }),
        ],
      }),
    );

    expect(
      connections.weak.map((way) => [way.device.id, way.kind, way.brokeAt]),
    ).toEqual([
      ["radiator", "tried", "Lock"],
      ["lock", "tried", undefined],
      ["sensor", "link", undefined],
    ]);
  });

  it("says nothing failed when a later try got through", () => {
    // Z-Wave keeps the try that broke next to the route that arrived:
    // `test_arrived_after_a_try_that_failed` in
    // `tests/test_xray_links_zwave.py`.
    const { overview, home: drawn } = home([
      device("radiator", { name: "Radiator", integration: "zwave_js" }),
      device("lock", { name: "Lock", integration: "zwave_js" }),
    ]);
    const zwave = { protocol: "zwave", entry_id: "zwave-entry" };
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("radiator", null, {
            ...zwave,
            route_for: "radiator",
            to_home: true,
          }),
          link("lock", "radiator", {
            ...zwave,
            uses: false,
            known_from: "tried",
            strength: "none",
            route_for: "radiator",
          }),
        ],
      }),
    );

    expect(connections.weak.map((way) => way.kind)).not.toContain("tried");
  });

  it("lists no weak signal of a node whose route says more", () => {
    // ZHA gives both: a route, and how well the last message arrived. The
    // route decides, in the list as in the count.
    const { overview, home: drawn } = home();
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [link("plug", "coordinator", { to_home: true })],
        signals: [
          signal("plug", {
            source: "zha",
            entry_id: "zha-entry",
            strength: "weak",
          }),
        ],
      }),
    );

    expect(connections.devices.get("plug")?.strength).toBe("strong");
    expect(connections.weak.map((way) => way.device.id)).not.toContain("plug");
  });

  it("puts the weakest signal first, by its number", () => {
    const { overview, home: drawn } = home([
      device("button", { integration: "mqtt" }),
      device("blinds", { integration: "mqtt" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [],
        signals: [
          signal("button", { strength: "weak", value: 100 }),
          signal("blinds", { strength: "weak", value: 1 }),
        ],
      }),
    );

    expect(connections.weak.map((way) => way.device.id)).toEqual([
      "blinds",
      "button",
    ]);
  });
});

describe("drawing the whole home", () => {
  it("puts each network's devices in a run, who passes others on first", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(drawn, overview, answer());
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
    const connections = readConnections(drawn, overview, answer());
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

  it("draws a line of the backbone from icon to icon", () => {
    const { overview, home: drawn } = home();
    const connections = readConnections(drawn, overview, answer());
    const layout = layoutHome(
      drawn,
      () => undefined,
      connectionSizes(connections, drawn.noRoom),
    );
    const picture = placeConnections(layout, connections, drawn.noRoom);
    const at = (id: string) =>
      picture.icons.find((icon) => icon.device.id === id)!;

    expect(picture.icons).toHaveLength(6);
    expect(picture.lines).toHaveLength(1);
    expect(picture.lines[0]!.d).toBe(
      curve(
        [at("plug").x, at("plug").y],
        [at("coordinator").x, at("coordinator").y],
      ),
    );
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
});

describe("nodes without a device on the whole home", () => {
  /** A Thread hop, from a device to a border router Home Assistant has no device for. */
  const thread = (
    from: string | null,
    to: string | null,
    overrides: Partial<XrayRealLink> = {},
  ) =>
    link(from, to, {
      protocol: "thread",
      source: "matter",
      entry_id: "matter-entry",
      unit: "rssi",
      value: -60,
      known_from: "hearing",
      ...overrides,
    });

  const BORDER_ROUTER = {
    to_node: "br-1",
    to_name: "Kitchen border router",
    to_home: true,
  };

  it("gives a device Home Assistant has but does not draw no place among them", () => {
    const { overview, home: drawn } = home([
      device("router", { integration: "matter" }),
      device("lock", { integration: "matter", domain: "lock" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          thread("lock", "router", { known_from: "child" }),
          // A registered device the picture leaves out, like a service.
          thread("router", "service", { to_node: "svc", to_home: true }),
        ],
      }),
    );

    expect(connections.nodes).toEqual([]);
    expect(
      connections.backbones.filter((hop) => hop.from === "router"),
    ).toEqual([]);
  });

  it("gives a border router without a device a place, with the way in of a router to it", () => {
    const { overview, home: drawn } = home([
      device("router", { integration: "matter" }),
      device("lock", { integration: "matter", domain: "lock" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          thread("lock", "router", { known_from: "child" }),
          thread("router", null, BORDER_ROUTER),
        ],
      }),
    );

    expect(connections.nodes).toEqual([
      {
        key: '["matter-entry","br-1"]',
        protocol: "thread",
        name: "Kitchen border router",
        home: true,
      },
    ]);
    expect(
      connections.backbones.map((each) => [each.from, each.to, each.node]),
    ).toEqual([["router", undefined, '["matter-entry","br-1"]']]);
  });

  it("gives no place to a node only a device that passes nothing on goes to", () => {
    const { overview, home: drawn } = home([
      device("lock", { integration: "matter", domain: "lock" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [thread("lock", null, { ...BORDER_ROUTER, strength: "weak" })],
      }),
    );

    // On the whole home only those that pass others on get a line: the
    // lock keeps its mark, the border router has no line to end.
    expect(connections.nodes).toEqual([]);
    expect(connections.backbones).toEqual([]);
    expect(isWeak(connections.devices.get("lock")?.strength)).toBe(true);
  });

  it("leaves out a hop between two nodes, and Bluetooth", () => {
    const { overview, home: drawn } = home([
      device("proxy", { integration: "esphome" }),
      device("tag", { integration: "bluetooth" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          thread(null, null, { from_node: "relay", ...BORDER_ROUTER }),
          link("tag", "proxy", {
            protocol: "bluetooth",
            source: "bluetooth",
            entry_id: "bt",
          }),
          link("proxy", null, {
            protocol: "bluetooth",
            source: "bluetooth",
            entry_id: "bt",
            to_node: "scanner",
            to_home: true,
          }),
        ],
      }),
    );

    expect(connections.nodes).toEqual([]);
  });

  it("marks the drawn lock weak when the Thread link comes from its twin", () => {
    const { overview, home: drawn } = home([
      device("lock", { integration: "nuki", domain: "lock" }),
      device("lock_matter", {
        integration: "matter",
        domain: "lock",
        twin_of: "lock",
      }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          thread("lock_matter", null, { ...BORDER_ROUTER, strength: "weak" }),
        ],
      }),
    );

    expect(isWeak(connections.devices.get("lock")?.strength)).toBe(true);
  });

  it("marks the lock weak when it is a part of a drawn device", () => {
    const { overview, home: drawn } = home([
      device("door", { integration: "matter", domain: "cover" }),
      device("lock", {
        integration: "matter",
        domain: "lock",
        part_of: "door",
      }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [thread("lock", null, { ...BORDER_ROUTER, strength: "weak" })],
      }),
    );

    expect(isWeak(connections.devices.get("lock")?.strength)).toBe(true);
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
    const connections = readConnections(drawn, overview, answer({ links }));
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

    const line = picture.lines.find((each) => each.backbone.node)!;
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

describe("a bridge that says whether it reaches its devices, like Hue's", () => {
  const hue = (device: string, status: XraySignal["status"]) =>
    signal(device, {
      source: "hue",
      entry_id: "hue-entry",
      node: `mac-${device}`,
      value: null,
      unit: null,
      status,
      strength: status === "one_way" ? "weak" : null,
    });
  const HUE_SOURCE = {
    protocol: "zigbee",
    integration: "hue",
    entry_id: "hue-entry",
    title: "Hue Bridge",
    problem: null,
    listen_only: [],
  };

  const read = (signals: XraySignal[]) => {
    const { overview, home: drawn } = home([
      device("lamp_2", { integration: "hue", hub: "bridge" }),
      device("lamp_3", { integration: "hue", hub: "bridge" }),
      device("lamp_4", { integration: "hue", hub: "bridge" }),
    ]);
    const base = answer();
    return readConnections(
      drawn,
      overview,
      answer({ signals, sources: [...base.sources, HUE_SOURCE] }),
    );
  };

  it("draws its devices on Zigbee, with what the bridge says, and keeps no hub note for them", () => {
    const connections = read([
      hue("bulb", "reached"),
      hue("lamp_2", "issue"),
      hue("lamp_3", "one_way"),
      hue("lamp_4", "unreachable"),
    ]);

    for (const id of ["bulb", "lamp_2", "lamp_3", "lamp_4"]) {
      expect(connections.devices.get(id)!.way).toBe("zigbee");
    }
    // Measured at a moment: the word is of now.
    expect(connections.devices.get("bulb")!.says).toEqual({
      status: "reached",
      by: "Hue Bridge",
      last: false,
    });
    expect(connections.hidden).toEqual([]);
    expect(connections.reachOnly).toEqual([
      {
        entry_id: "hue-entry",
        title: "Hue Bridge",
        devices: ["bulb", "lamp_2", "lamp_3", "lamp_4"],
      },
    ]);
  });

  it("marks only one way as weak: trouble and unreachable can be a switch at the wall", () => {
    const connections = read([
      hue("bulb", "reached"),
      hue("lamp_2", "issue"),
      hue("lamp_3", "one_way"),
      hue("lamp_4", "unreachable"),
    ]);

    expect(isWeak(connections.devices.get("bulb")!.strength)).toBe(false);
    expect(isWeak(connections.devices.get("lamp_4")!.strength)).toBe(false);
    expect(isWeak(connections.devices.get("lamp_2")!.strength)).toBe(false);
    expect(isWeak(connections.devices.get("lamp_3")!.strength)).toBe(true);
    expect(
      connections.weak.map((way) => [way.device.id, way.status, way.to]),
    ).toEqual([["lamp_3", "one_way", "Hue Bridge"]]);
  });

  it("counts on part of the home only the devices of that part", () => {
    const connections = read([hue("bulb", "reached"), hue("lamp_2", "issue")]);
    const part = cutConnections(connections, new Set(["bulb"]));

    expect(part.reachOnly.map((bridge) => bridge.devices)).toEqual([["bulb"]]);
  });

  it("says how well a part of the home is heard by the devices of that part", () => {
    // The bulb only has the bridge's word, lamp 2 a number of its own.
    const connections = read([hue("bulb", "reached"), signal("lamp_2")]);
    const heardIn = (ids: string[]) =>
      cutConnections(connections, new Set(ids)).protocols.find(
        (summary) => summary.protocol === "zigbee",
      )!.heard;

    expect(heardIn(["bulb", "lamp_2"])).toBe(true);
    expect(heardIn(["lamp_2"])).toBe(true);
    expect(heardIn(["bulb"])).toBe(false);
  });

  it("counts no device nothing was read of as heard, on part of the home", () => {
    const { overview, home: drawn } = home([
      device("lamp_2", { integration: "hue", hub: "bridge" }),
      device("unread", { integration: "zha" }),
    ]);
    const base = answer();
    // A number for lamp 2 elsewhere; the unread ZHA device has nothing.
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [],
        signals: [hue("bulb", "reached"), signal("lamp_2")],
        sources: [...base.sources, HUE_SOURCE],
      }),
    );
    const part = cutConnections(connections, new Set(["bulb", "unread"]));

    expect(connections.devices.get("unread")!.way).toBe("zigbee");
    expect(connections.devices.get("unread")!.heard).toBe(false);
    expect(
      part.protocols.find((summary) => summary.protocol === "zigbee")!.heard,
    ).toBe(false);
  });

  it("counts a device with a number next to the bridge's word as heard, on part of the home", () => {
    const { overview, home: drawn } = home([
      device("lamp_2", { integration: "hue", hub: "bridge" }),
    ]);
    const base = answer();
    // The bulb has both: the bridge's word, and a reading with a number.
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [],
        signals: [
          hue("bulb", "reached"),
          signal("bulb"),
          hue("lamp_2", "reached"),
        ],
        sources: [...base.sources, HUE_SOURCE],
      }),
    );

    expect(connections.devices.get("bulb")!.heard).toBe(true);
    expect(connections.devices.get("lamp_2")!.heard).toBe(false);
    expect(
      cutConnections(connections, new Set(["bulb"])).protocols.find(
        (summary) => summary.protocol === "zigbee",
      )!.heard,
    ).toBe(true);
    expect(
      cutConnections(connections, new Set(["lamp_2"])).protocols.find(
        (summary) => summary.protocol === "zigbee",
      )!.heard,
    ).toBe(false);
  });

  it("counts only a number of the network a device is drawn on as heard", () => {
    const { overview, home: drawn } = home();
    const base = answer();
    // The bridge's word on Zigbee, and a number a Bluetooth proxy heard.
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [],
        signals: [
          hue("bulb", "reached"),
          signal("bulb", { protocol: "bluetooth", source: "bluetooth" }),
        ],
        sources: [...base.sources, HUE_SOURCE],
      }),
    );
    const zigbee = (part: Connections) =>
      part.protocols.find((summary) => summary.protocol === "zigbee")!.heard;

    expect(connections.devices.get("bulb")!.way).toBe("zigbee");
    expect(connections.devices.get("bulb")!.heard).toBe(false);
    // The same answer for the whole home, and for a part of it.
    expect(zigbee(connections)).toBe(false);
    expect(zigbee(cutConnections(connections, new Set(["bulb"])))).toBe(false);
  });

  it("does not count a device the bridge reaches as weak on its network", () => {
    const connections = read([hue("bulb", "reached")]);
    const zigbee = connections.protocols.find(
      (summary) => summary.protocol === "zigbee",
    )!;

    expect(zigbee.weak).toBe(0);
  });

  it("does not count the bridge's word as hearing how well", () => {
    // No links: Zigbee Home Automation's routes say how well, the bridge not.
    const zigbeeOf = (signals: XraySignal[]) => {
      const { overview, home: drawn } = home([
        device("lamp_2", { integration: "hue", hub: "bridge" }),
      ]);
      return readConnections(
        drawn,
        overview,
        answer({ links: [], signals, sources: [HUE_SOURCE] }),
      ).protocols.find((summary) => summary.protocol === "zigbee")!;
    };

    // Only the bridge's words: nothing says how well a device is heard.
    expect(zigbeeOf([hue("bulb", "reached")]).heard).toBe(false);
    // One reading with a number next to it is.
    expect(zigbeeOf([hue("bulb", "reached"), signal("lamp_2")]).heard).toBe(
      true,
    );
  });

  it("counts a Bluetooth scanner hearing a device as hearing how well", () => {
    const { overview, home: drawn } = home([
      device("tag", { integration: "bluetooth" }),
    ]);
    const connections = readConnections(
      drawn,
      overview,
      answer({
        links: [
          link("tag", "proxy", {
            protocol: "bluetooth",
            source: "bluetooth",
            unit: "dBm",
            value: -70,
          }),
        ],
        signals: [],
      }),
    );
    const bluetooth = connections.protocols.find(
      (summary) => summary.protocol === "bluetooth",
    );

    expect(bluetooth?.heard).toBe(true);
  });
});

describe("a box that says the signal to each of its devices, like an Overkiz box", () => {
  const io = (device: string, overrides: Partial<XraySignal> = {}) =>
    signal(device, {
      protocol: "io_homecontrol",
      source: "overkiz",
      entry_id: "overkiz-entry",
      node: `io://1234-5678-6508/${device}`,
      unit: null,
      measured: { at: null, exact: false },
      ...overrides,
    });
  const OVERKIZ_SOURCE = {
    protocol: "io_homecontrol",
    integration: "overkiz",
    entry_id: "overkiz-entry",
    title: "TaHoma",
    problem: null,
    listen_only: ["shutter"],
  };

  const read = (signals: XraySignal[]) => {
    const { overview, home: drawn } = home([
      device("tahoma", { kind: "hub", integration: "overkiz" }),
      device("blinds", { integration: "overkiz", hub: "tahoma" }),
      device("screen", { integration: "overkiz", hub: "tahoma" }),
      device("shutter", { integration: "overkiz", hub: "tahoma" }),
    ]);
    const base = answer();
    return readConnections(
      drawn,
      overview,
      answer({ signals, sources: [...base.sources, OVERKIZ_SOURCE] }),
    );
  };

  it("leaves a network that never says when out of the oldest reading", () => {
    const connections = read([io("blinds", { strength: "medium", value: 58 })]);

    // Not the oldest, and no "at least" either: it has no age at all.
    expect(connections.oldest).toEqual({
      protocol: "zigbee",
      measured: TWO_HOURS_AGO,
    });
  });

  it("keeps the dated readings of a network a box also says something of", () => {
    // A TaHoma with Zigbee says nothing of when, next to ZHA that does.
    const connections = read([
      io("blinds", { protocol: "zigbee", strength: "medium", value: 58 }),
    ]);

    expect(connections.oldest).toEqual({
      protocol: "zigbee",
      measured: TWO_HOURS_AGO,
    });
  });

  it("draws its devices on io-homecontrol, heard, without a line", () => {
    const connections = read([
      io("blinds", { strength: "medium", value: 58 }),
      io("screen", { strength: "weak", value: 20 }),
    ]);

    expect(connections.devices.get("blinds")!.way).toBe("io_homecontrol");
    expect(connections.devices.get("screen")!.strength).toBe("weak");
    const summary = connections.protocols.find(
      (each) => each.protocol === "io_homecontrol",
    )!;
    expect(summary).toMatchObject({
      devices: 2,
      weak: 1,
      routes: false,
      heard: true,
    });
    expect(
      connections.backbones.filter((hop) => hop.protocol === "io_homecontrol"),
    ).toEqual([]);
    // A box's word is a number's word, not a bridge's reach.
    expect(connections.reachOnly).toEqual([]);
  });

  it("keeps no reach card for a box that cannot reach one device", () => {
    const connections = read([
      io("blinds", { strength: "medium", value: 58 }),
      io("screen", { strength: null, status: "unreachable" }),
    ]);

    // The box says how well for the blinds: it is no bridge that only
    // says whether.
    expect(connections.reachOnly).toEqual([]);
  });

  it("says the signal is between the box and the device, either way round", () => {
    const connections = read([
      io("screen", { strength: "weak", value: 20 }),
      io("blinds", { strength: "none", value: -89, unit: "dBm", rssi: -89 }),
    ]);
    const keys = (parts: { text: string }[]) =>
      parts.map((part) => part.text).join("");

    expect(
      connections.weak.map((way) => [way.device.id, way.to, way.box]),
    ).toEqual([
      ["blinds", "TaHoma", true],
      ["screen", "TaHoma", true],
    ]);
    expect(keys(weakSentence(connections.weak[0]!, (key) => key))).toBe(
      "xray.connections.weak_row.signal_between_none",
    );
    expect(keys(weakSentence(connections.weak[1]!, (key) => key))).toBe(
      "xray.connections.weak_row.signal_between",
    );
  });

  it("names the devices that only listen, also on part of the home", () => {
    const connections = read([io("blinds", { strength: "strong" })]);

    expect(connections.listenOnly).toEqual(["shutter"]);
    // Not hidden behind its box as well: only the screen, which says nothing.
    expect(connections.hidden.find((hub) => hub.id === "tahoma")?.devices).toBe(
      1,
    );
    expect(
      cutConnections(connections, new Set(["shutter"])).listenOnly,
    ).toEqual(["shutter"]);
    expect(cutConnections(connections, new Set(["blinds"])).listenOnly).toEqual(
      [],
    );
  });
});
