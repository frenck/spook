/** X-ray on one thing: the walk home, what it says, and the page. */
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import type {
  XrayFocus,
  XrayFocusDevice,
  XrayFocusOther,
  XrayLinkSource,
  XrayRealLink,
} from "@spook/shared/websocket/xray-focus";
import type { XrayAlwaysOn } from "@spook/shared/websocket/xray-always-on";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import type { XrayEvent } from "@spook/shared/websocket/xray-subscribe";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALWAYS_ON_EVERY } from "../src/composables/xray-energy";
import { focusTickMatters } from "../src/composables/xray-focus";
import { readFocus } from "../src/xray-focus";
import {
  believableAt,
  older,
  readRoute,
  routeRole,
  somethingBetween,
  type RouteHop,
  type RouteNode,
  type RouteRead,
} from "../src/xray-route";
import {
  routeNodeIcon,
  routerNamed,
  routeRoleSentence,
} from "../src/xray-route-icons";
import { ACCESS_POINT_ICON, NETWORK_SWITCH_ICON } from "../src/spook-icons";
import {
  hopSentence,
  measuredWords,
  problemSentence,
  routeSummary,
  strengthWord,
} from "../src/xray-route-words";
import {
  aloneSentence,
  momentWords,
  sinceWords,
  stopSentence,
  walkSummary,
  type FocusNames,
} from "../src/xray-focus-words";
import {
  homeAssistant,
  mountPanel,
  problemsAnswer,
  xrayOverview,
} from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
enableAutoUnmount(afterEach);

/** What the harness's `localize` says: the key and its values. */
const t = (key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key;
const list = (items: string[]) => items.join(" and ");

const row = (
  id: string,
  overrides: Partial<XrayFocusOther> = {},
): XrayFocusOther => ({
  id,
  name: id,
  kind: "device",
  integration: "zha",
  integration_name: "Zigbee Home Automation",
  hub: null,
  part_of: null,
  same_as: [],
  state: "ok",
  battery: null,
  domain: null,
  battery_low: false,
  area_inherited: false,
  area_from_whole: false,
  icon: null,
  twin_of: null,
  area: null,
  unavailable_since: null,
  ...overrides,
});

const device = (
  id: string,
  overrides: Partial<XrayFocusDevice> = {},
): XrayFocusDevice => ({
  ...row(id),
  manufacturer: null,
  model: null,
  entities: [],
  entities_elsewhere: [],
  entities_not_shown: 0,
  ...overrides,
});

const area = (id: string, name: string) => ({
  id,
  name,
  floor: null,
  icon: null,
  things: 1,
});

const focusOf = (overrides: Partial<XrayFocus> = {}): XrayFocus => ({
  entity: null,
  device: null,
  area: null,
  floor: null,
  way_home: [],
  route: [],
  route_known: false,
  links: [],
  route_sources: [],
  route_tried: [],
  listen_only: false,
  signals: [],
  behind: [],
  parts: [],
  others: {},
  pages: { device: null, entities: {} },
  ...overrides,
});

/**
 * A climate sensor in the living room, through a plug in the hallway, through
 * the coordinator in the utility room.
 */
const climate = (): XrayFocus =>
  focusOf({
    device: device("climate", {
      name: "Climate sensor",
      domain: "sensor",
      hub: "plug",
      area: "living",
      manufacturer: "Aqara",
      model: "lumi.weather",
      entities: [
        {
          entity_id: "sensor.climate_temperature",
          name: "Climate sensor Temperature",
          domain: "sensor",
          icon: null,
        },
      ],
      entities_not_shown: 2,
    }),
    area: area("living", "Living room"),
    way_home: [
      {
        kind: "through",
        from: "climate",
        to: "plug",
        area: area("hallway", "Hallway"),
        floor: null,
        area_inherited: false,
        area_from_whole: false,
      },
      {
        kind: "through",
        from: "plug",
        to: "coordinator",
        area: area("utility", "Utility room"),
        floor: null,
        area_inherited: false,
        area_from_whole: false,
      },
    ],
    others: {
      plug: row("plug", {
        name: "Hallway plug",
        kind: "hub",
        hub: "coordinator",
        area: "hallway",
      }),
      coordinator: row("coordinator", {
        name: "Zigbee coordinator",
        kind: "hub",
        area: "utility",
      }),
    },
    pages: {
      device: "/config/devices/device/climate",
      entities: {
        "sensor.climate_temperature":
          "/config/devices/device/climate?more-info-entity-id=sensor.climate_temperature&more-info-view=settings",
      },
    },
  });

/**
 * A Hue lamp through its bridge. The router sees the bridge too, and takes
 * it on through an access point to the gateway.
 */
const lamp = (): XrayFocus =>
  focusOf({
    device: device("lamp", {
      name: "Bedside lamp",
      domain: "light",
      hub: "bridge",
      area: "bedroom",
      integration: "hue",
      integration_name: "Philips Hue",
      state: "unavailable",
      unavailable_since: { at: null, exact: false },
    }),
    way_home: [
      {
        kind: "through",
        from: "lamp",
        to: "bridge",
        area: area("living", "Living room"),
        floor: null,
        area_inherited: false,
        area_from_whole: false,
      },
      {
        kind: "same_thing",
        from: "bridge",
        to: "client",
        area: area("living", "Living room"),
        floor: null,
        area_inherited: true,
        area_from_whole: false,
      },
      {
        kind: "through",
        from: "client",
        to: "ap",
        area: area("hallway", "Hallway"),
        floor: null,
        area_inherited: false,
        area_from_whole: false,
      },
      {
        kind: "through",
        from: "ap",
        to: "gateway",
        area: area("utility", "Utility room"),
        floor: null,
        area_inherited: false,
        area_from_whole: false,
      },
    ],
    others: {
      bridge: row("bridge", {
        name: "Hue Bridge",
        kind: "hub",
        integration: "hue",
        integration_name: "Philips Hue",
        area: "living",
        same_as: ["client"],
      }),
      client: row("client", {
        name: "Hue Bridge",
        integration: "unifi",
        integration_name: "UniFi Network",
        hub: "ap",
        area: "living",
        area_inherited: true,
        area_from_whole: false,
        same_as: ["bridge"],
        twin_of: "bridge",
      }),
      ap: row("ap", {
        name: "Access point",
        kind: "hub",
        integration: "unifi",
        integration_name: "UniFi Network",
        hub: "gateway",
        area: "hallway",
      }),
      gateway: row("gateway", {
        name: "Gateway",
        kind: "hub",
        integration: "unifi",
        integration_name: "UniFi Network",
        area: "utility",
      }),
    },
  });

/** The Zigbee network the climate sensor is in, read fine. */
const zigbee: XrayLinkSource = {
  protocol: "zigbee",
  integration: "zha",
  entry_id: "zha-entry",
  title: "Zigbee",
  problem: null,
  listen_only: [],
};

/** A hop of a real route, strong and measured exactly, unless told. */
const hop = (
  from: string | null,
  to: string | null,
  overrides: Partial<XrayRealLink> = {},
): XrayRealLink => ({
  from,
  to,
  from_node: `node-${from ?? "nobody"}`,
  to_node: `node-${to ?? "nobody"}`,
  protocol: "zigbee",
  source: "zha",
  entry_id: "zha-entry",
  uses: true,
  known_from: "route_table",
  strength: "strong",
  value: 200,
  unit: "lqi",
  heard_by: "to",
  measured: { at: "2026-12-04T10:00:00+00:00", exact: true },
  to_home: false,
  sleeps: false,
  ...overrides,
});

/**
 * The climate sensor as its network sees it: over the kitchen plug, not the
 * hallway plug the registry names, weak first, then strong, then home.
 */
const measuredClimate = (): XrayFocus => {
  const focus = climate();
  focus.others.kitchen = row("kitchen", {
    name: "Kitchen plug",
    hub: "coordinator",
    area: "kitchen",
  });
  focus.route = [
    hop("climate", "kitchen", {
      strength: "weak",
      measured: { at: "2026-12-04T08:00:00+00:00", exact: true },
    }),
    hop("kitchen", "coordinator", { to_home: true }),
  ];
  focus.route_known = true;
  focus.links = [focus.route[0]!];
  focus.route_sources = [zigbee];
  return focus;
};

/**
 * The climate sensor as Z-Wave last tried it: over the kitchen plug, and
 * the message broke between the plug and the stick. No route: nothing
 * arrived.
 */
const triedClimate = (): XrayFocus => {
  const focus = measuredClimate();
  const tried = { uses: false, known_from: "tried", protocol: "zwave" };
  focus.route = [];
  focus.route_known = false;
  focus.links = [];
  focus.route_tried = [
    hop("climate", "kitchen", { ...tried, strength: "weak" }),
    hop("kitchen", "coordinator", {
      ...tried,
      strength: "none",
      to_home: true,
    }),
  ];
  return focus;
};

/** A device as the overview has it: the row, without what only focus adds. */
const overviewRow = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({ ...row(id), ...overrides });

const names: FocusNames = {
  area: (id) => (id === null ? "No room yet" : id),
  floorOf: () => undefined,
  iconOf: () => null,
};

describe("reading the walk", () => {
  it("walks from the picked device up to its hub, a card per room", () => {
    const read = readFocus(climate());

    expect(read.stops.map((stop) => stop.id)).toEqual([
      "climate",
      "plug",
      "coordinator",
    ]);
    expect(read.walk.map((card) => card.area)).toEqual([
      "living",
      "hallway",
      "utility",
    ]);
    expect(read.hub?.id).toBe("coordinator");
    expect(read.beyond).toBeUndefined();
    // Each link says what it goes over: the integration of the one before.
    expect(read.stops[1]).toMatchObject({
      via: "through",
      over: "Zigbee Home Automation",
    });
  });

  it("says a stop's room came from the device it is a part of", () => {
    const answer = climate();
    // The premise: Home Assistant has the plug in no room of its own, and
    // the room it shows is the room of the device it is a part of.
    answer.others.plug!.area_inherited = false;
    answer.others.plug!.area_from_whole = true;
    const read = readFocus(answer);

    expect(read.stops[1]).toMatchObject({
      id: "plug",
      fromWhole: true,
      inherited: false,
    });
    expect(read.stops[0]?.fromWhole).toBe(false);
  });

  it("puts stops in the same room on one card", () => {
    const answer = climate();
    answer.others.plug!.area = "living";
    const read = readFocus(answer);

    expect(read.walk.map((card) => card.stops.map((stop) => stop.id))).toEqual([
      ["climate", "plug"],
      ["coordinator"],
    ]);
  });

  it("ends the walk where the network changes, and goes on from there once", () => {
    const read = readFocus(lamp());

    // Up to the hub the lamp talks to.
    expect(read.stops.map((stop) => stop.id)).toEqual(["lamp", "bridge"]);
    expect(read.hub?.id).toBe("bridge");
    // The bridge as the router sees it is not drawn again: the way goes on
    // from the access point.
    expect(read.beyond?.twin.id).toBe("client");
    expect(read.beyond?.stops.map((stop) => stop.id)).toEqual([
      "ap",
      "gateway",
    ]);
    expect(read.beyond?.stops[0]?.over).toBe("UniFi Network");
  });

  it("goes on at once for a device that talks to Home Assistant itself", () => {
    const answer = lamp();
    answer.device = device("bridge", {
      name: "Hue Bridge",
      kind: "hub",
      area: "living",
      same_as: ["client"],
    });
    answer.way_home = answer.way_home.slice(1);
    const read = readFocus(answer);

    expect(read.stops.map((stop) => stop.id)).toEqual(["bridge"]);
    expect(read.hub).toBeUndefined();
    expect(read.twins.map((twin) => twin.id)).toEqual(["client"]);
    expect(read.beyond?.stops.map((stop) => stop.id)).toEqual([
      "ap",
      "gateway",
    ]);
  });

  it("draws the picked device with its twins: working when one of them works", () => {
    const answer = lamp();
    answer.device = device("bridge", {
      name: "Hue Bridge",
      kind: "hub",
      state: "disabled",
      same_as: ["client"],
    });
    answer.way_home = [];
    const read = readFocus(answer);

    expect(read.picked?.mark).toBe("hub");
  });

  it("draws twins behind a hub once, and counts what is cut off with it", () => {
    const answer = focusOf({
      device: device("bridge", {
        name: "Hue Bridge",
        kind: "hub",
        state: "unavailable",
      }),
      behind: [
        {
          area: area("living", "Living room"),
          floor: null,
          devices: ["ceiling", "ceiling-twin", "floor"],
        },
        { area: null, floor: null, devices: ["spare"] },
      ],
      others: {
        ceiling: row("ceiling", { state: "unavailable", area: "living" }),
        "ceiling-twin": row("ceiling-twin", {
          twin_of: "ceiling",
          area: "living",
        }),
        floor: row("floor", { area: "living" }),
        spare: row("spare", { state: "unavailable" }),
      },
    });
    const read = readFocus(answer);

    expect(read.behind[0]?.devices.map((stop) => stop.id)).toEqual([
      "ceiling",
      "floor",
    ]);
    expect(read.behindCount).toBe(3);
    expect(read.cutOff.map((stop) => stop.id)).toEqual(["ceiling", "spare"]);
  });

  it("names a hub on the way as the likely cause only when all behind it are gone", () => {
    const answer = climate();
    answer.device!.state = "unavailable";
    answer.others.plug!.state = "unavailable";
    const behindPlug = (state: XrayDevice["state"]) =>
      xrayOverview({
        devices: [
          overviewRow("climate", { hub: "plug", state: "unavailable" }),
          overviewRow("motion", { hub: "plug", state }),
          overviewRow("plug", { hub: "coordinator", state: "unavailable" }),
        ],
      });

    expect(readFocus(answer, behindPlug("unavailable")).cause?.id).toBe("plug");
    // Something behind it still talks: the plug may not be why.
    expect(readFocus(answer, behindPlug("ok")).cause).toBeUndefined();
    // Switched off says nothing either way.
    expect(readFocus(answer, behindPlug("disabled")).cause?.id).toBe("plug");
  });

  it("names no hub while a twin behind it still reports", () => {
    const answer = climate();
    answer.device!.state = "unavailable";
    answer.others.plug!.state = "unavailable";
    const overview = xrayOverview({
      devices: [
        overviewRow("climate", { hub: "plug", state: "unavailable" }),
        overviewRow("motion", { hub: "plug", state: "unavailable" }),
        overviewRow("motion-twin", { hub: "plug", twin_of: "motion" }),
        overviewRow("plug", { hub: "coordinator", state: "unavailable" }),
      ],
    });

    expect(readFocus(answer, overview).cause).toBeUndefined();
  });

  it("names no hub with something reachable further down behind it", () => {
    const answer = climate();
    answer.device!.state = "unavailable";
    answer.others.plug!.state = "unavailable";
    answer.others.coordinator!.state = "unavailable";
    const overview = xrayOverview({
      devices: [
        overviewRow("climate", { hub: "plug", state: "unavailable" }),
        overviewRow("lamp", { hub: "plug" }),
        overviewRow("plug", { hub: "coordinator", state: "unavailable" }),
        overviewRow("motion", { hub: "plug2" }),
        overviewRow("plug2", { hub: "coordinator", state: "unavailable" }),
        overviewRow("coordinator", { state: "unavailable" }),
      ],
    });

    // The plug has a lamp that talks, and so does the coordinator, two
    // steps down through the other plug.
    expect(readFocus(answer, overview).cause).toBeUndefined();
  });

  it("says since when by the twin that makes it not reachable", () => {
    const answer = climate();
    answer.device!.state = "disabled";
    answer.device!.same_as = ["climate-wifi"];
    answer.others["climate-wifi"] = row("climate-wifi", {
      twin_of: "climate",
      state: "unavailable",
      unavailable_since: { at: "2026-11-02T20:14:00Z", exact: true },
    });
    const read = readFocus(answer);

    expect(read.picked?.mark).toBe("unreachable");
    expect(read.picked?.unavailableSince).toEqual({
      at: "2026-11-02T20:14:00Z",
      exact: true,
    });
  });

  it("says since when by the last twin to go, or not at all when one is unknown", () => {
    const answer = climate();
    answer.device!.state = "disabled";
    answer.device!.same_as = ["climate-wifi", "climate-matter"];
    answer.others["climate-wifi"] = row("climate-wifi", {
      twin_of: "climate",
      state: "unavailable",
      unavailable_since: { at: "2026-11-01T08:00:00Z", exact: true },
    });
    answer.others["climate-matter"] = row("climate-matter", {
      twin_of: "climate",
      state: "unavailable",
      unavailable_since: { at: "2026-11-02T20:14:00Z", exact: false },
    });

    expect(readFocus(answer).picked?.unavailableSince).toEqual({
      at: "2026-11-02T20:14:00Z",
      exact: false,
    });

    answer.others["climate-matter"]!.unavailable_since = {
      at: null,
      exact: false,
    };
    expect(readFocus(answer).picked?.unavailableSince).toBeNull();
  });

  it("draws a thing behind it the way its twins say it is", () => {
    const answer = focusOf({
      device: device("bridge", { kind: "hub" }),
      behind: [
        {
          area: area("living", "Living room"),
          floor: null,
          devices: ["lamp", "lamp-wifi"],
        },
      ],
      others: {
        lamp: row("lamp", { state: "disabled", area: "living" }),
        "lamp-wifi": row("lamp-wifi", {
          twin_of: "lamp",
          area: "living",
          battery_low: true,
        }),
      },
    });
    const lamp = readFocus(answer).behind[0]?.devices[0];

    expect(lamp?.id).toBe("lamp");
    expect(lamp?.mark).toBe("low");
  });

  it("names no cause without the overview to weigh it", () => {
    const answer = climate();
    answer.device!.state = "unavailable";
    answer.others.plug!.state = "unavailable";

    expect(readFocus(answer).cause).toBeUndefined();
  });

  it("names no hub with nothing behind it by the overview", () => {
    const answer = climate();
    answer.device!.state = "unavailable";
    answer.others.plug!.state = "unavailable";
    const overview = xrayOverview({
      devices: [
        overviewRow("climate", { state: "unavailable" }),
        overviewRow("plug", { hub: "coordinator", state: "unavailable" }),
      ],
    });

    expect(readFocus(answer, overview).cause).toBeUndefined();
  });

  it("names a device it is part of that is gone too: a part goes with it", () => {
    const answer = climate();
    answer.device!.state = "unavailable";
    answer.way_home[0]!.kind = "part_of";
    answer.others.plug!.state = "unavailable";
    const overview = xrayOverview({
      devices: [
        overviewRow("climate", { part_of: "plug", state: "unavailable" }),
        overviewRow("plug", { hub: "coordinator", state: "unavailable" }),
      ],
    });

    expect(readFocus(answer, overview).cause?.id).toBe("plug");
  });

  it("counts what connects through each hub on the way, twins once", () => {
    const overview = xrayOverview({
      devices: [
        overviewRow("climate", { hub: "plug" }),
        overviewRow("motion", { hub: "plug" }),
        overviewRow("motion-twin", { hub: "plug", twin_of: "motion" }),
        overviewRow("plug", { hub: "coordinator" }),
      ],
    });
    const read = readFocus(climate(), overview);

    expect(read.stops.map((stop) => stop.behind)).toEqual([0, 2, 1]);
  });

  it("counts a twin behind a hub its leader does not connect through", () => {
    const overview = xrayOverview({
      devices: [
        overviewRow("bridge", { hub: "plug" }),
        overviewRow("bridge-twin", { hub: "coordinator", twin_of: "bridge" }),
        overviewRow("plug", { hub: "coordinator" }),
      ],
    });
    const read = readFocus(climate(), overview);

    expect(read.stops.map((stop) => stop.behind)).toEqual([0, 1, 2]);
  });

  it("counts two twins behind a hub their leader does not use once", () => {
    const overview = xrayOverview({
      devices: [
        overviewRow("bridge", { hub: null }),
        overviewRow("bridge-wifi", { hub: "plug", twin_of: "bridge" }),
        overviewRow("bridge-matter", { hub: "plug", twin_of: "bridge" }),
        overviewRow("plug", { hub: "coordinator" }),
      ],
    });
    const read = readFocus(climate(), overview);

    expect(read.stops[1]?.behind).toBe(1);
  });

  it("draws a thing behind it once over all rooms, and drops a room left empty", () => {
    const answer = focusOf({
      device: device("bridge", { kind: "hub" }),
      behind: [
        {
          area: area("living", "Living room"),
          floor: null,
          devices: ["lamp-wifi", "floor"],
        },
        {
          area: area("hallway", "Hallway"),
          floor: null,
          devices: ["lamp-matter"],
        },
      ],
      others: {
        "lamp-wifi": row("lamp-wifi", { twin_of: "lamp", area: "living" }),
        floor: row("floor", { area: "living" }),
        "lamp-matter": row("lamp-matter", {
          twin_of: "lamp",
          area: "hallway",
        }),
      },
    });
    const read = readFocus(answer);

    expect(read.behind.map((group) => group.area?.id)).toEqual(["living"]);
    expect(read.behind[0]?.devices.map((stop) => stop.id)).toEqual([
      "lamp-wifi",
      "floor",
    ]);
    expect(read.behindCount).toBe(2);
  });

  it("has no walk for an entity without a device", () => {
    const read = readFocus(
      focusOf({
        entity: {
          entity_id: "input_boolean.guest",
          name: "Guest",
          domain: "input_boolean",
          icon: null,
          area: null,
          device: null,
          main: true,
          disabled: false,
        },
      }),
    );

    expect(read.picked).toBeUndefined();
    expect(read.walk).toEqual([]);
  });
});

describe("the walk in words", () => {
  it("says each stop in a whole sentence, in order", () => {
    const read = readFocus(climate());
    const said = read.stops.map((_, index) =>
      stopSentence(read.stops, index, names, t),
    );

    expect(said).toEqual([
      'xray.focus.walk.picked {"device":"Climate sensor","area":"living"}',
      'xray.focus.walk.through {"device":"Hallway plug","area":"hallway","from":"Climate sensor"}',
      'xray.focus.walk.through {"device":"Zigbee coordinator","area":"utility","from":"Hallway plug"}',
    ]);
  });

  it("says a stop without a room as such", () => {
    const answer = climate();
    answer.others.plug!.area = null;
    const read = readFocus(answer);

    expect(stopSentence(read.stops, 1, names, t)).toBe(
      'xray.focus.walk.through_no_room {"device":"Hallway plug","area":"No room yet","from":"Climate sensor"}',
    );
  });

  it("tells the way home, its steps, and where it goes on", () => {
    expect(walkSummary(readFocus(climate()), names, t, list)).toEqual([
      'xray.focus.say.first {"device":"Climate sensor","hub":"Hallway plug","area":"hallway"}',
      'xray.focus.say.next {"device":"Hallway plug","hub":"Zigbee coordinator","area":"utility"}',
      'xray.focus.say.steps {"count":2}',
    ]);
    expect(walkSummary(readFocus(lamp()), names, t, list)).toEqual([
      'xray.focus.say.first {"device":"Bedside lamp","hub":"Hue Bridge","area":"living"}',
      'xray.focus.say.goes_on {"device":"Hue Bridge","integration":"UniFi Network","list":"Access point and Gateway"}',
    ]);
  });

  it("says a device on its own talks to Home Assistant itself", () => {
    const answer = climate();
    answer.way_home = [];
    expect(walkSummary(readFocus(answer), names, t, list)).toEqual([
      'xray.focus.say.itself {"device":"Climate sensor"}',
    ]);
  });

  it("never says nothing is in between when its network measured more steps", () => {
    // A television on Wi-Fi: Home Assistant talks to it with no hub of its
    // own in between, and the Wi-Fi goes over an access point.
    const answer = climate();
    answer.way_home = [];
    const read = readFocus(answer);

    expect(walkSummary(read, names, t, list, true)).toEqual([
      'xray.focus.say.itself_measured {"device":"Climate sensor"}',
    ]);
    expect(walkSummary(read, names, t, list, false)).toEqual([
      'xray.focus.say.itself {"device":"Climate sensor"}',
    ]);
  });

  it("knows what stands between a device and Home Assistant on its way", () => {
    const route = (hops: number, state: string) =>
      ({ hops: Array.from({ length: hops }), state }) as unknown as RouteRead;

    // Straight to Home Assistant's own radio: nothing in between.
    expect(somethingBetween(route(1, "home"))).toBe(false);
    // A laptop on a FRITZ!, and from there nobody knows: the FRITZ! is.
    expect(somethingBetween(route(1, "short"))).toBe(true);
    expect(somethingBetween(route(2, "home"))).toBe(true);
    expect(somethingBetween(route(0, "unknown"))).toBe(false);
    expect(somethingBetween(undefined)).toBe(false);
    // Only tried, not a way in use: nothing is known to be on its way.
    expect(somethingBetween(route(2, "tried"))).toBe(false);
    expect(somethingBetween(route(1, "tried"))).toBe(false);
  });
});

describe("since when", () => {
  const hass = {
    language: "en",
    locale: { language: "en", time_format: "24" },
    config: { time_zone: "Europe/Amsterdam" },
  } as unknown as HomeAssistant;
  const now = new Date("2026-12-04T15:00:00Z");
  const when = (at: string) => momentWords(at, hass, now);

  it("writes today as a time, yesterday by name, and further back with a date", () => {
    expect(when("2026-12-04T08:30:00Z")).toBe("09:30");
    expect(when("2026-12-03T20:14:00Z")).toBe("yesterday, 21:14");
    expect(when("2026-12-01T20:14:00Z")).toBe("Tuesday 21:14");
    expect(when("2026-11-02T20:14:00Z")).toBe("Nov 2, 21:14");
    expect(when("2025-11-02T20:14:00Z")).toBe("Nov 2, 2025, 21:14");
  });

  it("goes by the day where the person is, not where the server is", () => {
    // 23:30 in Amsterdam, already tomorrow; still 22:30 the day before in UTC.
    const late = { ...hass, config: { time_zone: "UTC" } } as HomeAssistant;
    expect(
      momentWords(
        "2026-12-03T22:30:00Z",
        late,
        new Date("2026-12-04T01:00:00Z"),
      ),
    ).toBe("yesterday, 22:30");
  });

  it("says since, at least since, or that nobody knows yet", () => {
    expect(
      sinceWords({ at: "2026-12-04T08:30:00Z", exact: true }, when, t),
    ).toBe('xray.focus.since.exact {"when":"09:30"}');
    expect(
      sinceWords({ at: "2026-12-04T08:30:00Z", exact: false }, when, t),
    ).toBe('xray.focus.since.at_least {"when":"09:30"}');
    expect(sinceWords({ at: null, exact: false }, when, t)).toBe(
      "xray.focus.since.unknown",
    );
  });
});

describe("which ticks ask again", () => {
  const view = { focus: climate(), overview: xrayOverview() };

  it("asks again for any change to the registries", () => {
    expect(focusTickMatters({ changed: ["devices"], areas: [] }, view)).toBe(
      true,
    );
  });

  it("asks again on every link tick when it reads a network of it", () => {
    // A link tick can come in one with a state tick elsewhere: its rooms
    // are then not the link's. A network's problem may have changed.
    const measured = { focus: measuredClimate(), overview: xrayOverview() };
    expect(
      focusTickMatters({ changed: ["links"], areas: ["kitchen"] }, measured),
    ).toBe(true);
    expect(
      focusTickMatters(
        { changed: ["links", "states"], areas: ["bedroom"] },
        measured,
      ),
    ).toBe(true);
  });

  it("asks again for a link tick only where something on the page is, when it reads no network of it", () => {
    const unread = { focus: climate(), overview: xrayOverview() };
    expect(
      focusTickMatters({ changed: ["links"], areas: ["hallway"] }, unread),
    ).toBe(true);
    expect(
      focusTickMatters({ changed: ["links"], areas: ["bedroom"] }, unread),
    ).toBe(false);
  });

  it("asks again for a link tick that names no room, when it reads a network of it", () => {
    // A network that loads or goes without links, or a hop between two
    // nodes without a device, ticks without a room.
    const notLoaded = {
      focus: focusOf({
        device: device("climate"),
        route_sources: [{ ...zigbee, problem: "not_loaded" }],
      }),
      overview: xrayOverview(),
    };
    expect(focusTickMatters({ changed: ["links"], areas: [] }, notLoaded)).toBe(
      true,
    );
  });

  it("stays quiet on a link tick without a room for a device no network I read has", () => {
    const unread = { focus: climate(), overview: xrayOverview() };
    expect(focusTickMatters({ changed: ["links"], areas: [] }, unread)).toBe(
      false,
    );
  });

  it("asks again for a state only where something on the page is", () => {
    expect(
      focusTickMatters({ changed: ["states"], areas: ["hallway"] }, view),
    ).toBe(true);
    expect(
      focusTickMatters({ changed: ["states"], areas: ["bedroom"] }, view),
    ).toBe(false);
  });

  it("asks again for a state behind a hub on the way: it weighs the cause", () => {
    const behind = {
      focus: climate(),
      overview: xrayOverview({
        areas: [
          {
            id: "bedroom",
            name: "Bedroom",
            floor: null,
            icon: null,
            outside: false,
            outside_from: null,
            devices: ["motion"],
          },
        ],
        devices: [overviewRow("motion", { hub: "plug" })],
      }),
    };

    expect(
      focusTickMatters({ changed: ["states"], areas: ["bedroom"] }, behind),
    ).toBe(true);
  });

  it("asks again for a state further down behind a hub on the way", () => {
    const behind = {
      focus: climate(),
      overview: xrayOverview({
        areas: [
          {
            id: "attic",
            name: "Attic",
            floor: null,
            icon: null,
            outside: false,
            outside_from: null,
            devices: ["sensor"],
          },
        ],
        devices: [
          overviewRow("repeater", { hub: "coordinator" }),
          overviewRow("sensor", { hub: "repeater" }),
        ],
      }),
    };

    expect(
      focusTickMatters({ changed: ["states"], areas: ["attic"] }, behind),
    ).toBe(true);
  });

  it("asks again for anything while the thing is not there", () => {
    expect(
      focusTickMatters(
        { changed: ["states"], areas: ["bedroom"] },
        { focus: undefined, overview: xrayOverview() },
      ),
    ).toBe(true);
  });
});

describe("the way home, as measured", () => {
  const picked = (focus: XrayFocus) => readFocus(focus).picked;

  it("reads the route hop by hop, from the device up to Home Assistant", () => {
    const focus = measuredClimate();
    const walked = picked(focus);
    const route = readRoute(focus, walked);

    expect(route.state).toBe("home");
    expect(
      route.hops.map((each) => [each.from.name, each.to.name, each.strength]),
    ).toEqual([
      ["Climate sensor", "Kitchen plug", "weak"],
      ["Kitchen plug", "Zigbee coordinator", "strong"],
    ]);
    // The picked device is the stop the walk drew, not a new one.
    expect(route.hops[0]!.from.stop).toBe(walked);
    expect(route.integration).toBe("Zigbee Home Automation");
    expect(route.weak).toBe(1);
    expect(route.none).toBe(0);
  });

  it("is as old as its oldest hop", () => {
    const route = readRoute(measuredClimate(), undefined);
    expect(route.measured).toEqual({
      at: "2026-12-04T08:00:00+00:00",
      exact: true,
    });
  });

  it("says a route that stops short of Home Assistant as such", () => {
    const focus = measuredClimate();
    focus.route = [hop("climate", "kitchen")];
    focus.route_known = false;
    expect(readRoute(focus, undefined).state).toBe("short");
  });

  it("tells a network that says nothing from one I do not read", () => {
    const silent = focusOf({ device: device("lamp"), route_sources: [zigbee] });
    expect(readRoute(silent, undefined).state).toBe("unknown");

    const unread = focusOf({ device: device("lamp") });
    expect(readRoute(unread, undefined).state).toBe("not_read");
  });

  it("says what a bridge says of a device it gives no way for, like Hue's", () => {
    const hue = {
      protocol: "zigbee",
      integration: "hue",
      entry_id: "hue-entry",
      title: "Hue Bridge",
      problem: null,
      listen_only: [],
    };
    const said = (
      status: "reached" | "one_way" | "unreachable",
      at: string | null = "2026-12-05T10:00:00Z",
    ) =>
      readRoute(
        focusOf({
          device: device("lamp"),
          route_sources: [hue],
          signals: [
            {
              device: "lamp",
              node: "mac-lamp",
              protocol: "zigbee",
              source: "hue",
              entry_id: "hue-entry",
              strength: status === "one_way" ? "weak" : null,
              value: null,
              unit: null,
              rssi: null,
              measured: { at, exact: at !== null },
              status,
            },
          ],
        }),
        undefined,
      );

    expect(said("reached").state).toBe("reach");
    expect(said("reached").reach).toEqual({
      status: "reached",
      by: "Hue Bridge",
      last: false,
    });
    // While the bridge cannot be heard: its last word, of no known moment.
    expect(said("reached", null).reach?.last).toBe(true);
    expect(said("one_way").reach?.status).toBe("one_way");
    expect(said("unreachable").reach?.status).toBe("unreachable");
    // No hops, no number: nothing to draw a bar for.
    expect(said("reached").hops).toEqual([]);
  });

  it("says the signal between a box and its device, like an Overkiz box", () => {
    const overkiz = {
      protocol: "io_homecontrol",
      integration: "overkiz",
      entry_id: "overkiz-entry",
      title: "TaHoma",
      problem: null,
      listen_only: [],
    };
    const read = readRoute(
      focusOf({
        device: device("blinds"),
        route_sources: [overkiz],
        signals: [
          {
            device: "blinds",
            node: "io://1234-5678-6508/6380765",
            protocol: "io_homecontrol",
            source: "overkiz",
            entry_id: "overkiz-entry",
            strength: "weak",
            value: 20,
            unit: null,
            rssi: null,
            measured: { at: null, exact: false },
            status: null,
          },
        ],
      }),
      undefined,
    );

    expect(read.state).toBe("between");
    expect(read.between).toEqual({ strength: "weak", by: "TaHoma" });
    expect(read.hops).toEqual([]);
  });

  it("says a device that only listens does so, not that nothing is known", () => {
    const overkiz = {
      protocol: "io_homecontrol",
      integration: "overkiz",
      entry_id: "overkiz-entry",
      title: "TaHoma",
      problem: null,
      listen_only: ["shutter"],
    };
    const read = readRoute(
      focusOf({
        device: device("shutter"),
        route_sources: [overkiz],
        listen_only: true,
      }),
      undefined,
    );

    expect(read.state).toBe("listen_only");
  });

  it("never says a box's word on a device it cannot reach is only its last", () => {
    const overkiz = {
      protocol: "io_homecontrol",
      integration: "overkiz",
      entry_id: "overkiz-entry",
      title: "TaHoma",
      problem: null,
      listen_only: [],
    };
    const read = readRoute(
      focusOf({
        device: device("blinds"),
        route_sources: [overkiz],
        signals: [
          {
            device: "blinds",
            node: "io://1234-5678-6508/6380765",
            protocol: "io_homecontrol",
            source: "overkiz",
            entry_id: "overkiz-entry",
            strength: null,
            value: null,
            unit: null,
            rssi: null,
            // A box never says when, also while Home Assistant hears it fine.
            measured: { at: null, exact: false },
            status: "unreachable",
          },
        ],
      }),
      undefined,
    );

    expect(read.reach).toEqual({
      status: "unreachable",
      by: "TaHoma",
      last: false,
    });
  });

  it("keeps the networks that could not be read", () => {
    const focus = focusOf({
      device: device("lamp"),
      route_sources: [{ ...zigbee, problem: "not_loaded" }],
    });
    const route = readRoute(focus, undefined);

    expect(route.state).toBe("unknown");
    expect(route.problems.map((source) => source.problem)).toEqual([
      "not_loaded",
    ]);
    expect(problemSentence(route.problems[0]!, t)).toBe(
      'xray.links.problems.not_loaded {"integration":"Zigbee"}',
    );
  });

  it("says a network with its link quality off in its own sentence", () => {
    const source = {
      ...zigbee,
      integration: "mqtt",
      title: "Zigbee2MQTT",
      problem: "link_quality_off",
      listen_only: [],
    };

    expect(problemSentence(source, t)).toBe(
      'xray.links.problems.link_quality_off {"integration":"Zigbee2MQTT"}',
    );
  });

  it("says a scanner that does not listen in its own sentence", () => {
    const source = {
      ...zigbee,
      protocol: "bluetooth",
      integration: "bluetooth",
      title: "Kitchen proxy",
      problem: "not_listening",
      listen_only: [],
    };

    expect(problemSentence(source, t)).toBe(
      'xray.links.problems.not_listening {"integration":"Kitchen proxy"}',
    );
  });

  it("reads the way last tried as tried, never as the way in use", () => {
    const focus = triedClimate();
    const route = readRoute(focus, picked(focus));

    expect(route.state).toBe("tried");
    expect(route.hops.map((each) => [each.from.name, each.to.name])).toEqual([
      ["Climate sensor", "Kitchen plug"],
      ["Kitchen plug", "Zigbee coordinator"],
    ]);
    expect(route.hops.every((each) => each.tried)).toBe(true);
    expect(route.none).toBe(1);
    expect(routeSummary(route, t)).toEqual(["xray.focus.route.say.tried"]);
    expect(hopSentence(route.hops[1]!, t)).toBe(
      'xray.focus.route.hop_tried {"from":"Kitchen plug","to":"Zigbee coordinator","strength":"xray.focus.route.said.none"}',
    );
  });

  it("takes a route that arrived over a way last tried", () => {
    const focus = triedClimate();
    focus.route = measuredClimate().route;
    focus.route_known = true;

    expect(readRoute(focus, undefined).state).toBe("home");
  });

  it("says a server too old to know its links in its own sentence", () => {
    const source = {
      ...zigbee,
      protocol: "thread",
      integration: "matter",
      title: "Matter",
      problem: "server_too_old",
      listen_only: [],
    };

    expect(problemSentence(source, t)).toBe(
      'xray.links.problems.server_too_old {"integration":"Matter"}',
    );
  });

  it("names a border router without a device by its host name", () => {
    const focus = measuredClimate();
    focus.route = [
      hop("climate", null, {
        protocol: "thread",
        to_node: "4a:2f:00:00:00:00:00:01",
        to_name: "otbr-living-room",
        to_home: true,
      }),
    ];
    const route = readRoute(focus, picked(focus));

    expect(route.hops[0]!.to).toEqual({
      address: "4a:2f:00:00:00:00:00:01",
      stop: undefined,
      name: "otbr-living-room",
    });
  });

  it("says a problem it has no sentence for as could not read", () => {
    const source = { ...zigbee, problem: "something_new" };

    expect(problemSentence(source, t)).toBe(
      'xray.links.problems.could_not_read {"integration":"Zigbee"}',
    );
  });

  it("draws a node without a device by its address, with no page", () => {
    const focus = measuredClimate();
    focus.route = [
      hop("climate", null, { to_node: "00:12:4b:00:00:00:00:ee" }),
      hop(null, "coordinator", {
        from_node: "00:12:4b:00:00:00:00:ee",
        to_home: true,
      }),
    ];
    const route = readRoute(focus, picked(focus));

    expect(route.hops[0]!.to).toEqual({
      address: "00:12:4b:00:00:00:00:ee",
      stop: undefined,
      name: "00:12:4b:00:00:00:00:ee",
    });
  });

  it("names a node without a device the way its network does, when it does", () => {
    const focus = measuredClimate();
    focus.route = [hop("climate", null, { to_name: "Garden router" })];
    expect(readRoute(focus, undefined).hops[0]!.to.name).toBe("Garden router");
  });

  it("never says a hop without a reading is fine", () => {
    const focus = measuredClimate();
    focus.route = [hop("climate", "kitchen", { strength: null })];
    const [only] = readRoute(focus, undefined).hops;

    expect(strengthWord(only!.strength, t)).toBe(
      "xray.focus.route.strength.unknown",
    );
    expect(hopSentence(only!, t)).toContain("xray.focus.route.said.unknown");
  });

  it("says a cable is a cable, never that its reading is missing", () => {
    const focus = measuredClimate();
    focus.route = [
      hop("climate", "kitchen", { strength: null, protocol: "wired" }),
    ];
    const [only] = readRoute(focus, undefined).hops;

    expect(only!.protocol).toBe("wired");
    expect(strengthWord(only!.strength, t, false, only!.protocol)).toBe(
      "xray.focus.route.strength.cable",
    );
    expect(hopSentence(only!, t)).toContain("xray.focus.route.said.cable");
    // Only without a strength: a Wi-Fi hop with no reading is still none.
    expect(strengthWord(null, t, false, "wifi")).toBe(
      "xray.focus.route.strength.unknown",
    );
  });

  it("says Okay for medium, and that a message did not get there for none", () => {
    expect(strengthWord("medium", t)).toBe("xray.focus.route.strength.medium");
    expect(strengthWord("none", t, true)).toBe(
      "xray.focus.route.strength.none",
    );
  });

  it("says too weak for a none nobody tried a message over", () => {
    // Link quality 0 in a table, or a Bluetooth device under -100 dBm: a
    // reading, not a message that did not arrive.
    expect(strengthWord("none", t)).toBe("xray.focus.route.strength.too_weak");
    expect(strengthWord("weak", t, true)).toBe(
      "xray.focus.route.strength.weak",
    );

    const focus = measuredClimate();
    focus.route = [hop("climate", "kitchen", { strength: "none" })];
    const [only] = readRoute(focus, undefined).hops;
    expect(hopSentence(only!, t)).toContain("xray.focus.route.said.too_weak");
  });

  it("says a hop worked out from who hears whom is probably the way", () => {
    const focus = measuredClimate();
    focus.route = [hop("climate", "kitchen", { known_from: "hearing" })];
    const [only] = readRoute(focus, undefined).hops;

    expect(only!.probably).toBe(true);
    expect(hopSentence(only!, t)).toContain("xray.focus.route.hop_probably");
  });

  it("takes a way of knowing it has not heard of yet as sure as its table", () => {
    const focus = measuredClimate();
    focus.route = [hop("climate", "kitchen", { known_from: "tried" })];
    expect(readRoute(focus, undefined).hops[0]!.probably).toBe(false);
  });

  it("tells the steps, and how many are weak or too weak", () => {
    const focus = measuredClimate();
    focus.route = [
      hop("climate", "kitchen", { strength: "none" }),
      hop("kitchen", "coordinator", { strength: "weak", to_home: true }),
    ];
    expect(routeSummary(readRoute(focus, undefined), t)).toEqual([
      'xray.focus.route.say.steps {"count":2}',
      'xray.focus.route.say.weak {"count":1}',
      'xray.focus.route.say.too_weak {"count":1}',
    ]);
    expect(routeSummary(readRoute(focusOf(), undefined), t)).toEqual([]);
  });
});

describe("how old the route is", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const words = (at: string | null, exact: boolean) =>
    measuredWords({ measured: { at, exact }, hops: [] }, "en", now, t);

  it("says how long ago, at least how long ago, or that I do not know", () => {
    expect(words("2026-12-04T10:00:00Z", true)).toBe(
      'xray.focus.route.age.exact {"when":"2 hours ago"}',
    );
    expect(words("2026-12-04T10:00:00Z", false)).toBe(
      'xray.focus.route.age.at_least {"when":"2 hours ago"}',
    );
    expect(words(null, false)).toBe("xray.focus.route.age.unknown");
  });

  it("says at least a moment ago, never at least now", () => {
    expect(words("2026-12-04T11:59:30Z", false)).toBe(
      "xray.focus.route.age.at_least_moment",
    );
    expect(words("2026-12-04T11:59:30Z", true)).toBe(
      'xray.focus.route.age.exact {"when":"now"}',
    );
  });

  it("does not believe a clock that is ahead, or one never set", () => {
    // A minute ahead is a clock a bit off: that is now.
    expect(words("2026-12-04T12:01:00Z", true)).toBe(
      'xray.focus.route.age.exact {"when":"now"}',
    );
    expect(words("2026-12-05T12:00:00Z", true)).toBe(
      "xray.focus.route.age.unknown",
    );
    expect(words("1970-01-01T00:00:00Z", true)).toBe(
      "xray.focus.route.age.unknown",
    );
    expect(words("2000-01-01T00:00:00Z", false)).toBe(
      "xray.focus.route.age.unknown",
    );
    expect(words("not a moment", true)).toBe("xray.focus.route.age.unknown");
    // Long ago, but a real moment: said as it is.
    expect(believableAt({ at: "2024-12-04T12:00:00Z", exact: true }, now)).toBe(
      "2024-12-04T12:00:00Z",
    );
  });

  // The cases of `test_older` in `tests/xray/links/test_link.py`: the backend
  // and the page give one route one age.
  it("takes the older of two, and unknown over both", () => {
    const early = { at: "2026-12-04T08:00:00Z", exact: false };
    const late = { at: "2026-12-04T10:00:00Z", exact: true };
    expect(older(early, late)).toEqual(early);
    expect(older(late, early)).toEqual(early);
    expect(older(late, { at: null, exact: false })).toEqual({
      at: null,
      exact: false,
    });
    expect(older(late, { ...late, exact: false })).toEqual({
      at: late.at,
      exact: false,
    });
  });

  // The cases of `test_older_is_exact_only_when_both_are` in
  // `tests/xray/links/test_link.py`.
  it("says at least when the other hop is only at least, even a later one", () => {
    // Measured at 10:00 or before: it may be older than the exact 08:00.
    const exact = { at: "2026-12-04T08:00:00Z", exact: true };
    const atMost = { at: "2026-12-04T10:00:00Z", exact: false };
    expect(older(exact, atMost)).toEqual({ at: exact.at, exact: false });
    expect(older(atMost, exact)).toEqual({ at: exact.at, exact: false });
  });

  it("does not know when, if any hop has a moment it cannot believe", () => {
    const focus = measuredClimate();
    focus.route[1]!.measured = { at: "2026-12-05T12:00:00Z", exact: true };
    const read = readRoute(focus, undefined);
    expect(measuredWords(read, "en", now, t)).toBe(
      "xray.focus.route.age.unknown",
    );
  });
});

/** Home Assistant with X-ray's focus command, and a way to tick. */
const withFocus = (answer: (() => XrayFocus) | "not_found" | "fails") => {
  const fake = homeAssistant();
  fake.state.xray = xrayOverview({
    areas: [
      {
        id: "living",
        name: "Living room",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: [],
      },
      {
        id: "hallway",
        name: "Hallway",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: [],
      },
      {
        id: "utility",
        name: "Utility room",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: [],
      },
    ],
  });
  let failing = answer === "fails";
  const faked = fake.callWS.getMockImplementation()!;
  fake.callWS.mockImplementation((async (message: Record<string, unknown>) => {
    if (message.type !== "spook/xray/focus") {
      return faked(message);
    }
    if (answer === "not_found") {
      throw { code: "not_found", message: "There is no device." };
    }
    if (failing) {
      throw { code: "unknown_error", message: "Broken." };
    }
    return structuredClone(answer === "fails" ? climate() : answer());
  }) as typeof faked);

  fake.hass.states = {
    "sensor.climate_temperature": {
      entity_id: "sensor.climate_temperature",
      state: "21.5",
      attributes: { unit_of_measurement: "°C" },
    } as unknown as HassEntity,
  };
  fake.hass.formatEntityName = () => "Temperature";
  fake.hass.formatEntityState = (state: HassEntity) =>
    `${state.state} ${String(state.attributes.unit_of_measurement)}`;

  const subscribe = vi.mocked(fake.hass.connection.subscribeMessage);
  // Every follow of the page hears it: the device, and what measures
  // power for its block.
  const tick = (event: XrayEvent) => {
    for (const [listener, message] of subscribe.mock.calls) {
      if (message.type === "spook/xray/subscribe") {
        (listener as (event: XrayEvent) => void)(event);
      }
    }
  };
  const asks = () =>
    fake.callWS.mock.calls.filter(
      ([message]) => message.type === "spook/xray/focus",
    );
  const heal = () => {
    failing = false;
  };
  return { ...fake, tick, asks, heal };
};

describe("the page of a device", () => {
  it("shows the routes row of its own Zigbee2MQTT only, and reads again when they change", async () => {
    const { hass, state, tick, asks } = withFocus(climate);
    hass.user = { id: "frenck", name: "Frenck", is_admin: true };
    const bridge = (id: string, devices: string[]) => ({
      bridge: id,
      entry_id: "mqtt-entry",
      topic: id,
      devices,
      asking_since: null,
      taken: null,
      unanswered: null,
      failure: null,
    });
    state.zigbee2mqttRoutes = [
      bridge("downstairs", ["climate", "plug"]),
      bridge("upstairs", ["bedroom_sensor"]),
    ];
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const rows = wrapper.findAll("[data-xray-zigbee2mqtt-network]");
    expect(
      rows.map((row) => row.attributes("data-xray-zigbee2mqtt-network")),
    ).toEqual(["downstairs"]);
    expect(rows[0]!.text()).toContain(
      "<component.spook.config_panel.xray.zigbee2mqtt_routes.never_device>",
    );
    expect(state.zigbee2mqttAsked).toEqual([]);

    // Routes that came again, the same but newer, tick no `links`.
    const before = asks().length;
    tick({ changed: ["zigbee2mqtt_routes"], areas: [] });
    await flushPromises();
    expect(asks()).toHaveLength(before + 1);
    expect(state.zigbee2mqttAsked).toEqual([]);
  });

  it("shows the routes row of the Zigbee2MQTT of a twin or of what it is part of", async () => {
    // The climate sensor is part of a strip, whose twin is the Zigbee2MQTT
    // device: the way home of the page is that one's.
    const { hass, state } = withFocus(() => {
      const focus = climate();
      focus.device!.part_of = "strip";
      focus.others.strip = row("strip", { same_as: ["strip-z2m"] });
      focus.others["strip-z2m"] = row("strip-z2m", { twin_of: "strip" });
      return focus;
    });
    hass.user = { id: "frenck", name: "Frenck", is_admin: true };
    state.zigbee2mqttRoutes = [
      {
        bridge: "downstairs",
        entry_id: "mqtt-entry",
        topic: "zigbee2mqtt",
        devices: ["strip-z2m"],
        asking_since: null,
        taken: null,
        unanswered: null,
        failure: null,
      },
    ];
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    expect(
      wrapper
        .findAll("[data-xray-zigbee2mqtt-network]")
        .map((each) => each.attributes("data-xray-zigbee2mqtt-network")),
    ).toEqual(["downstairs"]);
    expect(wrapper.find("[data-xray-zigbee2mqtt-ask]").exists()).toBe(true);
  });

  it("shows the routes row on the page of the bridge itself", async () => {
    const { hass, state } = withFocus(climate);
    hass.user = { id: "frenck", name: "Frenck", is_admin: true };
    state.zigbee2mqttRoutes = [
      {
        bridge: "climate",
        entry_id: "mqtt-entry",
        topic: "zigbee2mqtt",
        devices: ["plug"],
        asking_since: null,
        taken: null,
        unanswered: null,
        failure: null,
      },
    ];
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    expect(
      wrapper.find('[data-xray-zigbee2mqtt-network="climate"]').exists(),
    ).toBe(true);
  });

  it("asks for the device once followed, and again when a tick matters", async () => {
    const { hass, tick, asks } = withFocus(climate);
    await mountPanel(hass, "/xray/device/climate");

    expect(asks()).toHaveLength(1);
    expect(asks()[0]?.[0]).toEqual({
      type: "spook/xray/focus",
      device_id: "climate",
    });

    tick({ changed: ["states"], areas: ["bedroom"] });
    await flushPromises();
    expect(asks()).toHaveLength(1);

    tick({ changed: ["states"], areas: ["utility"] });
    await flushPromises();
    expect(asks()).toHaveLength(2);
  });

  it("asks for the home's connections once, and again only when they change", async () => {
    // The network rows of the side: the same ticks as the Connections lens.
    const { hass, callWS, tick } = withFocus(climate);
    const connectionAsks = () =>
      callWS.mock.calls.filter(
        ([message]) => message.type === "spook/xray/connections",
      );
    await mountPanel(hass, "/xray/device/climate");

    expect(connectionAsks()).toHaveLength(1);
    // The whole home: no floor, no area.
    expect(connectionAsks()[0]?.[0]).toEqual({
      type: "spook/xray/connections",
    });

    tick({ changed: ["states"], areas: ["utility"] });
    await flushPromises();
    expect(connectionAsks()).toHaveLength(1);

    tick({ changed: ["links"], areas: [] });
    await flushPromises();
    expect(connectionAsks()).toHaveLength(2);
  });

  it("says a failed read of its network beside it, and shows it once a retry answers", async () => {
    const { hass, state } = withFocus(climate);
    state.refuseXrayConnections = { code: "unknown_error", message: "Broken." };
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");
    await flushPromises();

    const problem = () => wrapper.find("[data-xray-network-problem]");
    expect(problem().text()).toContain(
      "<component.spook.config_panel.xray.connections.network.failed>",
    );
    // The rest of the page stays: only what its network says is missing.
    expect(wrapper.find("[data-xray-problem]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-landing]").exists()).toBe(true);

    state.refuseXrayConnections = undefined;
    await problem().find("[data-xray-retry]").trigger("click");
    await flushPromises();
    expect(problem().exists()).toBe(false);
  });

  it("asks for an entity by its ID", async () => {
    const { hass, asks } = withFocus(climate);
    await mountPanel(hass, "/xray/entity/sensor.climate_temperature");

    expect(asks()[0]?.[0]).toEqual({
      type: "spook/xray/focus",
      entity_id: "sensor.climate_temperature",
    });
  });

  it("says a bridge's word is its last while nobody knows when it was said", async () => {
    const lamp = (at: string | null) => (): XrayFocus =>
      focusOf({
        device: device("climate", { name: "Lamp", domain: "light" }),
        route_sources: [
          {
            protocol: "zigbee",
            integration: "hue",
            entry_id: "hue-entry",
            title: "Hue Bridge",
            problem: null,
            listen_only: [],
          },
        ],
        signals: [
          {
            device: "climate",
            node: "mac-lamp",
            protocol: "zigbee",
            source: "hue",
            entry_id: "hue-entry",
            strength: null,
            value: null,
            unit: null,
            rssi: null,
            measured: { at, exact: at !== null },
            status: "reached",
          },
        ],
      });
    const reachOf = async (at: string | null) => {
      const { hass } = withFocus(lamp(at));
      const { wrapper } = await mountPanel(hass, "/xray/device/climate");
      return wrapper.find("[data-xray-route-reach]").text();
    };

    const now = await reachOf("2026-12-05T10:00:00Z");
    expect(now).toContain('xray.focus.route.reach {"by":"Hue Bridge"');
    expect(now).not.toContain("reach_last");
    expect(await reachOf(null)).toContain(
      'xray.focus.route.reach_last {"by":"Hue Bridge"',
    );
  });

  it("gives a screen reader the walk as an ordered list of sentences", async () => {
    const { hass } = withFocus(climate);
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const walk = wrapper.find("[data-xray-walk]");
    expect(walk.element.tagName).toBe("OL");
    const said = walk
      .findAll("[data-xray-walk-card] .sr-only")
      .map((sentence) => sentence.text());
    expect(said).toEqual([
      '<component.spook.config_panel.xray.focus.walk.picked {"device":"Climate sensor","area":"Living room"}>',
      // The picked tile says itself, with every mark it has.
      '<component.spook.config_panel.xray.room.device.label {"device":"Climate sensor"}>',
      '<component.spook.config_panel.xray.focus.walk.through {"device":"Hallway plug","area":"Hallway","from":"Climate sensor"}>',
      '<component.spook.config_panel.xray.focus.walk.through {"device":"Zigbee coordinator","area":"Utility room","from":"Hallway plug"}>',
    ]);
    // The end of the walk says what it is.
    expect(walk.find("[data-xray-walk-home]").text()).toContain(
      'xray.focus.walk.home {"device":"Zigbee coordinator"}',
    );
  });

  it("links every other device to its own walk, and the picked one to nothing", async () => {
    const { hass } = withFocus(climate);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/device/climate?view=list",
    );

    const picked = wrapper.find('[data-xray-stop="climate"]');
    expect(picked.element.tagName).toBe("DIV");
    expect(picked.attributes("aria-current")).toBe("page");
    const plug = wrapper.find('[data-xray-stop="plug"]');
    // The view comes along, so the way back lands in the list.
    expect(plug.attributes("href")).toBe("/xray/device/plug?view=list");
    expect(plug.attributes("aria-label")).toContain("Hallway plug");
  });

  it("puts the keyboard on the name of the thing on arrival", async () => {
    const { hass } = withFocus(climate);
    await mountPanel(hass, "/xray/device/climate");
    await flushPromises();

    expect(document.activeElement?.textContent?.trim()).toBe("Climate sensor");
    expect(
      (document.activeElement as HTMLElement).dataset.xrayFocusHeading,
    ).toBeDefined();
  });

  it("goes back to the whole home in the view and the lens it came from", async () => {
    const { hass } = withFocus(climate);
    await mountPanel(hass, "/xray/device/climate?view=list&lens=connections");
    await flushPromises();

    const home = document.querySelector("[data-xray-focus-main] a")!;
    expect(home.getAttribute("href")).toBe("/xray?view=list&lens=connections");
  });

  it("lands before the breadcrumb and the walk, so Tab goes on to them", async () => {
    const { hass } = withFocus(climate);
    await mountPanel(hass, "/xray/device/climate");
    await flushPromises();

    const landed = document.activeElement!;
    const firstLink = document.querySelector("[data-xray-focus-main] a")!;
    expect(
      landed.compareDocumentPosition(firstLink) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps Home Assistant one select away", async () => {
    const navigate = vi.fn();
    vi.spyOn(window, "parent", "get").mockReturnValue({
      customPanel: { navigate },
    } as unknown as Window);
    const { hass } = withFocus(climate);
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const open = wrapper.find("[data-xray-open-device]");
    expect(open.attributes("href")).toBe("/config/devices/device/climate");
    await open.trigger("click", { button: 0 });
    expect(navigate).toHaveBeenCalledWith("/config/devices/device/climate");
  });

  it("shows the entities with their state, and counts the rest", async () => {
    const { hass } = withFocus(climate);
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const entities = wrapper.find("[data-xray-focus-entities]");
    const chip = entities.find("[data-xray-entity]");
    expect(chip.text()).toContain("Temperature");
    expect(chip.text()).toContain("21.5 °C");
    expect(entities.text()).toContain(
      'xray.focus.entities.not_shown {"count":2}',
    );
  });

  it("says so when the device is not there, with the way back", async () => {
    const { hass } = withFocus("not_found");
    const { wrapper } = await mountPanel(hass, "/xray/device/gone?view=list");

    const missing = wrapper.find("[data-xray-missing]");
    expect(missing.text()).toContain("xray.focus.missing.device_title");
    expect(wrapper.find("[data-xray-retry]").exists()).toBe(false);
    expect(missing.find("a").attributes("href")).toBe("/xray?view=list");
  });

  it("puts the keyboard on the heading that says it is not there", async () => {
    const { hass } = withFocus("not_found");
    await mountPanel(hass, "/xray/device/gone");
    await flushPromises();

    const landed = document.activeElement as HTMLElement;
    expect(landed.tagName).toBe("H2");
    expect(landed.closest("[data-xray-missing]")).not.toBeNull();
  });

  it("does not call a part of a device alone", async () => {
    const { hass } = withFocus(() => {
      const answer = climate();
      answer.device!.part_of = "plug";
      answer.way_home[0]!.kind = "part_of";
      return answer;
    });
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    expect(wrapper.find('[data-xray-note="alone"]').exists()).toBe(false);
  });

  it("shows a twin in the room of its leader, where it is drawn", async () => {
    const { hass } = withFocus(() => {
      const answer = climate();
      answer.device!.twin_of = "climate-zha";
      answer.device!.same_as = ["climate-zha"];
      answer.others["climate-zha"] = row("climate-zha", { area: "hallway" });
      return answer;
    });
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const show = wrapper.find("[data-xray-show-in-room]");
    expect(show.attributes("href")).toBe(
      "/xray/area/hallway?device=climate-zha",
    );
  });

  it("lands on the name of the thing after a retry", async () => {
    const { hass, heal } = withFocus("fails");
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const retry = wrapper.find("[data-xray-retry]");
    expect(retry.exists()).toBe(true);
    (retry.element as HTMLElement).focus();
    heal();
    await retry.trigger("click");
    await flushPromises();
    await flushPromises();

    expect(
      (document.activeElement as HTMLElement).dataset.xrayFocusHeading,
    ).toBeDefined();
  });
});

describe("the way home on the page", () => {
  it("names Zigbee2MQTT for its routes, not the MQTT of its devices", async () => {
    const { hass } = withFocus(() => {
      const focus = measuredClimate();
      for (const each of [focus.device!, ...Object.values(focus.others)]) {
        each.integration = "mqtt";
        each.integration_name = "MQTT";
      }
      focus.route = focus.route.map((link) => ({
        ...link,
        source: "mqtt",
        entry_id: "broker",
      }));
      focus.route_sources = [
        {
          ...zigbee,
          integration: "mqtt",
          entry_id: "broker",
          title: "Zigbee2MQTT",
        },
      ];
      return focus;
    });
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    expect(wrapper.find("[data-xray-registry]").text()).toContain(
      '"integration":"Zigbee2MQTT"',
    );
  });

  it("draws the measured route with a sentence a hop, next to the walk", async () => {
    const { hass } = withFocus(measuredClimate);
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const route = wrapper.find("[data-xray-route]");
    expect(route.attributes("data-state")).toBe("home");
    const hops = route.find("[data-xray-route-hops]");
    expect(hops.element.tagName).toBe("OL");
    expect(
      hops
        .findAll("[data-xray-route-step] .sr-only")
        .map((each) => each.text()),
    ).toEqual([
      '<component.spook.config_panel.xray.focus.route.hop {"from":"Climate sensor","to":"Kitchen plug","strength":"<component.spook.config_panel.xray.focus.route.said.weak>"}>',
      // The picked tile says itself and its room, with every mark it has.
      '<component.spook.config_panel.xray.focus.route.tile {"device":"Climate sensor","area":"Living room"}>',
      '<component.spook.config_panel.xray.focus.route.hop {"from":"Kitchen plug","to":"Zigbee coordinator","strength":"<component.spook.config_panel.xray.focus.route.said.strong>"}>',
      '<component.spook.config_panel.xray.focus.route.home {"device":"Zigbee coordinator"}>',
    ]);
    // Its end is said by the hop before it: no empty item in the list.
    expect(route.find("[data-xray-route-home]").attributes("aria-hidden")).toBe(
      "true",
    );

    // What Home Assistant says stays, with the sentence that both are true.
    expect(wrapper.find("[data-xray-registry]").text()).toContain(
      "route.registry.both",
    );
    expect(wrapper.find("[data-xray-walk]").exists()).toBe(true);

    // The side lists the same way, with how old it is.
    expect(wrapper.find("[data-xray-focus-route]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-focus-way]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-focus-route-age]").text()).toContain(
      "route.age.exact",
    );
  });

  it("says how many stops are past the edge of a way that scrolls, and shows the next", async () => {
    const { hass } = withFocus(measuredClimate);
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const hops = wrapper.find("[data-xray-route-hops]");
    const rect = (left: number, right: number) =>
      ({ left, right, top: 0, bottom: 80, width: right - left }) as DOMRect;
    vi.spyOn(hops.element, "getBoundingClientRect").mockReturnValue(
      rect(0, 300),
    );
    // A row from right to left: the device on the right, home on the left.
    // Home is out of view, the coordinator half.
    const places = [
      rect(160, 290),
      rect(20, 140),
      rect(-90, 10),
      rect(-200, -100),
    ];
    // A step is its stop and the link that leaves it, to the left: the
    // coordinator's link runs past the edge, the coordinator itself not.
    hops.findAll(":scope > li").forEach((step, index) => {
      const stop = places[index]!;
      vi.spyOn(step.element, "getBoundingClientRect").mockReturnValue(
        rect(stop.left - 25, stop.right),
      );
      vi.spyOn(
        step.find("[data-xray-route-stop]").element,
        "getBoundingClientRect",
      ).mockReturnValue(stop);
    });
    Object.defineProperty(hops.element, "scrollWidth", { value: 500 });
    Object.defineProperty(hops.element, "clientWidth", { value: 300 });
    const scrollBy = vi.fn();
    hops.element.scrollBy = scrollBy;
    await hops.trigger("scroll");

    // A row that scrolls is reached by the keyboard, and says what it is.
    expect(hops.attributes("tabindex")).toBe("0");
    expect(hops.attributes("aria-label")).toContain("route.stops");

    const left = wrapper.find("[data-xray-route-more-left]");
    expect(left.element.tagName).toBe("BUTTON");
    expect(left.text()).toContain('xray.room.more_left {"count":2}');
    expect(wrapper.find("[data-xray-route-more-right]").exists()).toBe(false);

    // The next stop shows whole: the coordinator's start at the edge.
    await left.trigger("click");
    expect(scrollBy).toHaveBeenCalledWith(
      expect.objectContaining({ left: -90 - 6 }),
    );
  });

  it("gives a way that fits no pill and no stop for the keyboard", async () => {
    const { hass } = withFocus(measuredClimate);
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const hops = wrapper.find("[data-xray-route-hops]");
    expect(hops.attributes("tabindex")).toBeUndefined();
    expect(wrapper.find("[data-xray-route-more-left]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-route-more-right]").exists()).toBe(false);
  });

  it("measures the way again when its stops grow and the row does not, like when the words of a new language arrive", async () => {
    // A browser's observer, told which element grew: here only the stops.
    const watched: { measure: () => void; targets: Element[] }[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private readonly entry: { measure: () => void; targets: Element[] };
        constructor(measure: () => void) {
          this.entry = { measure, targets: [] };
          watched.push(this.entry);
        }
        observe(target: Element) {
          this.entry.targets.push(target);
        }
        disconnect() {
          this.entry.targets = [];
        }
      },
    );
    const { hass } = withFocus(measuredClimate);
    const { wrapper, hassRef } = await mountPanel(hass, "/xray/device/climate");
    const hops = wrapper.find("[data-xray-route-hops]");
    expect(wrapper.find("[data-xray-route-more-left]").exists()).toBe(false);

    // The language changes first; its words come in after, and make the
    // stops wider than the row, which keeps its size.
    hassRef.value = { ...hassRef.value, language: "nl" };
    await flushPromises();
    const rect = (left: number, right: number) =>
      ({ left, right, top: 0, bottom: 80, width: right - left }) as DOMRect;
    vi.spyOn(hops.element, "getBoundingClientRect").mockReturnValue(
      rect(0, 300),
    );
    const places = [
      rect(160, 290),
      rect(20, 140),
      rect(-90, 10),
      rect(-200, -100),
    ];
    const steps = hops.findAll(":scope > li");
    steps.forEach((step, index) => {
      const stop = places[index]!;
      vi.spyOn(step.element, "getBoundingClientRect").mockReturnValue(
        rect(stop.left - 25, stop.right),
      );
      vi.spyOn(
        step.find("[data-xray-route-stop]").element,
        "getBoundingClientRect",
      ).mockReturnValue(stop);
    });
    Object.defineProperty(hops.element, "scrollWidth", { value: 500 });
    Object.defineProperty(hops.element, "clientWidth", { value: 300 });

    // Only a stop's own observer says so.
    const grown = steps[0]!.element;
    const observers = watched.filter((each) => each.targets.includes(grown));
    expect(observers).toHaveLength(1);
    observers[0]!.measure();
    await flushPromises();

    expect(wrapper.find("[data-xray-route-more-left]").text()).toContain(
      'xray.room.more_left {"count":2}',
    );
    expect(hops.attributes("tabindex")).toBe("0");
  });

  it("links a device on the route to its own page, and an address to none", async () => {
    const { hass } = withFocus(() => {
      const focus = measuredClimate();
      focus.route = [
        hop("climate", null, { to_node: "00:12:4b:00:00:00:00:ee" }),
        hop(null, "kitchen", { from_node: "00:12:4b:00:00:00:00:ee" }),
      ];
      focus.route_known = false;
      return focus;
    });
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const route = wrapper.find("[data-xray-route]");
    expect(route.attributes("data-state")).toBe("short");
    const address = route.find(
      '[data-xray-route-address="00:12:4b:00:00:00:00:ee"]',
    );
    expect(address.element.tagName).toBe("DIV");
    expect(address.find("a").exists()).toBe(false);
    expect(route.find('[data-xray-stop="kitchen"]').attributes("href")).toBe(
      "/xray/device/kitchen",
    );
    expect(
      route.find("[data-xray-route-short]").attributes("aria-hidden"),
    ).toBe("true");
    // No "up to Home Assistant" for a way that does not get there.
    expect(route.find("[data-xray-route-intro]").exists()).toBe(false);
    expect(route.find("[data-xray-route-home]").exists()).toBe(false);
  });

  it("links the first device on the route when it is not the picked one", async () => {
    // The route of a part can start at the device it is part of.
    const { hass } = withFocus(() => {
      const focus = measuredClimate();
      focus.route = [hop("kitchen", "coordinator", { to_home: true })];
      return focus;
    });
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const route = wrapper.find("[data-xray-route]");
    const kitchen = route.find('[data-xray-stop="kitchen"]');
    expect(kitchen.attributes("href")).toBe("/xray/device/kitchen");
    expect(kitchen.attributes("aria-current")).toBeUndefined();
  });

  it("says the marks of a device on the route to a screen reader", async () => {
    const { hass } = withFocus(() => {
      const focus = measuredClimate();
      focus.others.kitchen = { ...focus.others.kitchen!, state: "unavailable" };
      return focus;
    });
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const kitchen = wrapper
      .find("[data-xray-route]")
      .find('[data-xray-stop="kitchen"]');
    expect(kitchen.attributes("aria-label")).toContain(
      "xray.focus.since.unknown",
    );
  });

  it("says the room of a device on the route to a screen reader", async () => {
    const { hass } = withFocus(measuredClimate);
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const kitchen = wrapper
      .find("[data-xray-route]")
      .find('[data-xray-stop="kitchen"]');
    expect(kitchen.attributes("aria-label")).toContain(
      'xray.focus.route.tile {"device":"Kitchen plug","area":"kitchen"}',
    );
  });

  it("draws the way last tried, and never says it is the way in use", async () => {
    const { hass } = withFocus(triedClimate);
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const route = wrapper.find("[data-xray-route]");
    expect(route.attributes("data-state")).toBe("tried");
    expect(route.find("[data-xray-route-intro]").exists()).toBe(false);
    expect(route.find("[data-xray-route-tried]").text()).toContain(
      'xray.focus.route.tried {"integration":"Zigbee Home Automation","device":"Climate sensor"}',
    );
    const links = route.findAll(".xray-route-link[data-tried]");
    expect(links.map((each) => each.attributes("data-strength"))).toEqual([
      "weak",
      "none",
    ]);
    // One sentence per pill, so a language can put the word where it goes.
    expect(links[0]!.text()).toMatch(
      /^<\S+\.route\.tried_pill \{"strength":"<\S+\.route\.strength\.weak>"\}>$/,
    );
    // Nobody knows a way that works: no "both are true" below it either.
    expect(wrapper.find("[data-xray-registry]").text()).not.toContain(
      "xray.focus.route.registry.both",
    );
    // Nothing arrived: no Home Assistant at its end, and no word it does.
    expect(route.find("[data-xray-route-home]").exists()).toBe(false);
    expect(route.text()).not.toContain("xray.focus.route.home");
    expect(route.text()).not.toContain("xray.focus.route.intro");

    const side = wrapper.find("[data-xray-focus-route]");
    expect(side.attributes("data-state")).toBe("tried");
    expect(side.text()).toContain("xray.focus.route.tried_short");
    expect(side.text()).toMatch(
      /route\.tried_pill \{"strength":"<\S+\.route\.strength\.none>"\}/,
    );
    expect(side.text()).not.toContain("xray.focus.walk.home_short");
    expect(wrapper.find("[data-xray-focus-said]").text()).toContain(
      "xray.focus.route.say.tried",
    );
  });

  it("says in one sentence that the network has not told the way", async () => {
    const { hass } = withFocus(() => ({
      ...climate(),
      route_sources: [zigbee],
    }));
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    expect(wrapper.find("[data-xray-route-unknown]").text()).toContain(
      "route.unknown_no_name",
    );
    expect(wrapper.find("[data-xray-route-hops]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-walk]").exists()).toBe(true);
  });

  it("says a network that could not be read, with its own sentence", async () => {
    const { hass } = withFocus(() => ({
      ...climate(),
      route_sources: [{ ...zigbee, problem: "could_not_read" }],
    }));
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    expect(wrapper.find("[data-xray-route-problem]").text()).toContain(
      'xray.links.problems.could_not_read {"integration":"Zigbee"}',
    );
    expect(wrapper.find("[data-xray-route-unknown]").exists()).toBe(false);
  });

  it("says an RTS device only listens, plainly, never as a warning", async () => {
    const { hass } = withFocus(() => ({
      ...climate(),
      route_sources: [
        {
          protocol: "io_homecontrol",
          integration: "overkiz",
          entry_id: "overkiz-entry",
          title: "TaHoma",
          problem: null,
          listen_only: ["climate"],
        },
      ],
      listen_only: true,
    }));
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    const line = wrapper.find("[data-xray-route-listen-only]");
    expect(line.text()).toContain("xray.focus.route.listen_only");
    expect(line.attributes("data-tone")).toBeUndefined();
    expect(wrapper.find("[data-xray-route-unknown]").exists()).toBe(false);
  });

  it("draws no route at all for a device of a network I do not read", async () => {
    const { hass } = withFocus(climate);
    const { wrapper } = await mountPanel(hass, "/xray/device/climate");

    expect(wrapper.find("[data-xray-route]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-registry]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-focus-way]").exists()).toBe(true);
  });

  it("asks again on a link tick, and on a state tick only about a room on the page", async () => {
    const { hass, tick, asks } = withFocus(measuredClimate);
    await mountPanel(hass, "/xray/device/climate");
    expect(asks()).toHaveLength(1);

    tick({ changed: ["states"], areas: ["bedroom"] });
    await flushPromises();
    expect(asks()).toHaveLength(1);

    tick({ changed: ["links", "states"], areas: ["bedroom"] });
    await flushPromises();
    expect(asks()).toHaveLength(2);
  });
});

describe("its power on the page", () => {
  beforeEach(() => {
    // A fixed afternoon: an hour back is always today, whenever this runs.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(new Date("2026-12-05T12:20:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const said = (key: string, params?: Record<string, string>) =>
    `<component.spook.config_panel.xray.${key}${params ? ` ${JSON.stringify(params)}` : ""}>`;

  /** The climate sensor with a meter of its own, named in the settings. */
  const withPower = (lens = "") => {
    const fake = withFocus(climate);
    fake.state.xrayEnergy = {
      set_up: true,
      sources: [],
      meters: [
        {
          energy: "sensor.climate_energy",
          power: "sensor.climate_power",
          name: "Heater",
          included_in: null,
          energy_only: false,
          minus_now: [],
          device: "climate",
          area: "living",
        },
      ],
      sensors: [
        {
          entity_id: "sensor.climate_power",
          kind: "power",
          device: "climate",
          area: "living",
          counted: true,
          source: false,
          statistics: true,
        },
      ],
      devices: {
        climate: { its_power: ["sensor.climate_power"], energy: [] },
      },
    };
    fake.state.xrayEnergyToday = {
      ...fake.state.xrayEnergyToday,
      set_up: true,
      until: "2026-12-05T12:15:00Z",
      devices: { climate: { kwh: 1.9, at_least: false, name: "Heater" } },
    };
    const now = new Date();
    fake.state.powerHours = {
      "sensor.climate_power": [
        { start: now.getTime() - 60 * 60_000, mean: 600, max: 2140 },
      ],
    };
    fake.hass.states = {
      ...fake.hass.states,
      "sensor.climate_power": {
        entity_id: "sensor.climate_power",
        state: "640",
        attributes: { unit_of_measurement: "W", device_class: "power" },
      } as unknown as HassEntity,
    };
    const statistics = () =>
      fake.callWS.mock.calls.filter(
        ([message]) => message.type === "recorder/statistics_during_period",
      );
    const page = `/xray/device/climate${lens}`;
    return { ...fake, statistics, page };
  };

  it("shows now, today, its hours and how it counts, asking hours again an hour later", async () => {
    const { hass, statistics, page } = withPower();
    const { wrapper } = await mountPanel(hass, page);
    await flushPromises();

    const block = wrapper.find("[data-xray-focus-power]");
    expect(block.exists()).toBe(true);
    expect(block.find('[data-xray-power-tile="now"]').text()).toContain("640");
    expect(block.find('[data-xray-power-tile="today"]').text()).toContain(
      "1.9",
    );
    expect(block.find('[data-xray-power-tile="highest"]').text()).toContain(
      "2.14",
    );
    expect(block.find("[data-xray-power-bars]").exists()).toBe(true);
    // Every hour with a number, in words, for a screen reader.
    expect(block.findAll("[data-xray-power-hours] li")).toHaveLength(1);
    expect(block.find("[data-xray-power-sentence]").text()).toBe(
      said("focus.power.counted_as", { name: "Heater" }),
    );
    expect(wrapper.find('[data-xray-know="energy"]').text()).toContain(
      said("focus.power.side_as", { name: "Heater" }),
    );

    expect(statistics()).toHaveLength(1);
    expect(statistics()[0]?.[0]).toMatchObject({
      statistic_ids: ["sensor.climate_power"],
      period: "hour",
      types: ["mean", "max"],
      // Up to now: an imported hour ahead is no part of today so far.
      end_time: expect.any(String),
    });

    vi.advanceTimersByTime(60 * 60_000);
    await flushPromises();
    expect(statistics()).toHaveLength(2);
  });

  it("keeps now, today and the sentence when its hours fail, without an error", async () => {
    const { hass, state, page } = withPower();
    state.refusePowerHours = { code: "unknown_error", message: "Broken." };
    const { wrapper } = await mountPanel(hass, page);
    await flushPromises();

    const block = wrapper.find("[data-xray-focus-power]");
    expect(block.find('[data-xray-power-tile="now"]').exists()).toBe(true);
    expect(block.find('[data-xray-power-tile="today"]').exists()).toBe(true);
    expect(block.find("[data-xray-power-sentence]").text()).not.toBe("");
    expect(block.find("[data-xray-power-bars]").exists()).toBe(false);
    expect(block.find('[data-xray-power-tile="highest"]').exists()).toBe(false);
    expect(wrapper.find("[data-xray-problem]").exists()).toBe(false);
  });

  it("shows no hours and no highest without statistics", async () => {
    const { hass, state, page } = withPower();
    state.powerHours = {};
    const { wrapper } = await mountPanel(hass, page);
    await flushPromises();

    const block = wrapper.find("[data-xray-focus-power]");
    expect(block.exists()).toBe(true);
    expect(block.find("[data-xray-power-bars]").exists()).toBe(false);
    expect(block.find('[data-xray-power-tile="highest"]').exists()).toBe(false);
  });

  it("says once that a device is not on the energy dashboard", async () => {
    const { hass, state, statistics, page } = withPower();
    state.xrayEnergy = {
      ...state.xrayEnergy,
      meters: [],
      sensors: state.xrayEnergy.sensors.map((sensor) => ({
        ...sensor,
        counted: false,
      })),
    };
    const { wrapper } = await mountPanel(hass, page);
    await flushPromises();

    const block = wrapper.find("[data-xray-focus-power]");
    const now = block.find('[data-xray-power-tile="now"]');
    expect(now.text()).toContain("640");
    expect(now.text()).not.toContain(said("energy.room.tile.not_counted"));
    expect(block.find("[data-xray-power-sentence]").text()).toBe(
      said("focus.power.not_counted"),
    );
    expect(statistics()).toHaveLength(0);
  });

  it("drops yesterday's hours at the home's midnight, not the browser's", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    // 23:50 in Tokyo, the home; still the afternoon where the browser is.
    vi.setSystemTime(new Date("2026-12-05T14:50:00Z"));
    const { hass, state, page } = withPower();
    hass.locale = { ...hass.locale, time_zone: "local" };
    hass.config = { ...hass.config, time_zone: "Asia/Tokyo" };
    state.powerHours = {
      "sensor.climate_power": [
        { start: Date.parse("2026-12-05T01:00:00Z"), mean: 600, max: 2140 },
      ],
    };
    const { wrapper } = await mountPanel(hass, page);
    await flushPromises();
    const block = () => wrapper.find("[data-xray-focus-power]");
    expect(block().find("[data-xray-power-bars]").exists()).toBe(true);

    vi.setSystemTime(new Date("2026-12-05T15:05:00Z"));
    vi.advanceTimersByTime(5_000);
    await flushPromises();
    expect(block().find("[data-xray-power-bars]").exists()).toBe(false);
    expect(block().find('[data-xray-power-tile="highest"]').exists()).toBe(
      false,
    );
  });

  it("asks today's statistics only when its block has a Today", async () => {
    const todays = (calls: { mock: { calls: [Record<string, unknown>][] } }) =>
      calls.mock.calls.filter(
        ([message]) => message.type === "spook/xray/energy_today",
      );

    const counted = withPower();
    await mountPanel(counted.hass, counted.page);
    await flushPromises();
    expect(todays(counted.callWS)).not.toHaveLength(0);

    // The same sensor, as the solar panels': a source has no Today.
    const source = withPower();
    source.state.xrayEnergy = {
      ...source.state.xrayEnergy,
      meters: [],
      sources: [
        {
          type: "solar",
          name: null,
          power: "sensor.climate_power",
          power_flows: {},
          energy: {},
          device: "climate",
          area: "living",
        },
      ],
      sensors: source.state.xrayEnergy.sensors.map((sensor) => ({
        ...sensor,
        counted: false,
        source: true,
      })),
    };
    const { wrapper } = await mountPanel(source.hass, source.page);
    await flushPromises();
    expect(wrapper.find("[data-xray-focus-power]").exists()).toBe(true);
    expect(todays(source.callWS)).toHaveLength(0);
  });

  it("draws no chart for a highest without one average", async () => {
    const { hass, state, page } = withPower();
    state.powerHours = {
      "sensor.climate_power": [
        { start: Date.parse("2026-12-05T11:00:00Z"), mean: null, max: 2140 },
      ],
    };
    const { wrapper } = await mountPanel(hass, page);
    await flushPromises();

    const block = wrapper.find("[data-xray-focus-power]");
    expect(block.find('[data-xray-power-tile="highest"]').text()).toContain(
      "2.14",
    );
    expect(block.find("[data-xray-power-bars]").exists()).toBe(false);
  });

  it("says a failed read in place of the block, and shows it once a retry answers", async () => {
    const { hass, state, page } = withPower();
    state.refuseXrayEnergy = { code: "unknown_error", message: "Broken." };
    hass.entities = {
      ...hass.entities,
      "sensor.climate_power": {
        entity_id: "sensor.climate_power",
        device_id: "climate",
      },
    };
    const { wrapper } = await mountPanel(hass, page);
    await flushPromises();

    const problem = () => wrapper.find("[data-xray-focus-power-problem]");
    expect(problem().text()).toContain(said("focus.power.failed"));
    expect(wrapper.find("[data-xray-focus-power]").exists()).toBe(false);
    // The rest of the page stays: only its power could not be read.
    expect(wrapper.find("[data-xray-problem]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-landing]").exists()).toBe(true);

    // Failing again leaves it there.
    await problem().find("[data-xray-retry]").trigger("click");
    await flushPromises();
    expect(problem().exists()).toBe(true);

    state.refuseXrayEnergy = undefined;
    await problem().find("[data-xray-retry]").trigger("click");
    await flushPromises();
    expect(problem().exists()).toBe(false);
    expect(wrapper.find("[data-xray-focus-power]").exists()).toBe(true);
  });

  it("says nothing of a failed read on the page of a device that measures no power", async () => {
    // Like a door sensor: its one entity is no power or energy sensor.
    const { hass, state, page } = withPower();
    state.refuseXrayEnergy = { code: "unknown_error", message: "Broken." };
    hass.states = {
      ...hass.states,
      "binary_sensor.climate_door": {
        entity_id: "binary_sensor.climate_door",
        state: "off",
        attributes: { device_class: "door" },
      } as unknown as HassEntity,
    };
    hass.entities = {
      ...hass.entities,
      "binary_sensor.climate_door": {
        entity_id: "binary_sensor.climate_door",
        device_id: "climate",
      },
    };
    const { wrapper } = await mountPanel(hass, page);
    await flushPromises();

    expect(wrapper.find("[data-xray-focus-power-problem]").exists()).toBe(
      false,
    );
    expect(wrapper.find("[data-xray-focus-power]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-landing]").exists()).toBe(true);
  });

  it("has no block, and asks no hours, without energy settings", async () => {
    const { hass, state, statistics, page } = withPower();
    state.xrayEnergy = { ...state.xrayEnergy, set_up: false };
    const { wrapper } = await mountPanel(hass, page);
    await flushPromises();

    expect(wrapper.find("[data-xray-focus-power]").exists()).toBe(false);
    expect(wrapper.find('[data-xray-know="energy"]').exists()).toBe(false);
    expect(statistics()).toHaveLength(0);
  });

  describe("always on", () => {
    const LOWS = [41, 42, 42, 43, 42, 41, 42];
    const DAYS = [
      "2026-11-28",
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
    ];

    const withWeek = (
      overrides: Partial<XrayAlwaysOn["devices"][number]> = {},
    ) => {
      const fake = withPower();
      fake.state.xrayAlwaysOn = {
        ...fake.state.xrayAlwaysOn,
        set_up: true,
        days: DAYS,
        devices: [
          {
            device: "climate",
            area: "living",
            watts: 42,
            kwh_a_day: 1.01,
            lows: LOWS,
            reason: null,
            from: null,
            meant_on: false,
            ...overrides,
          },
        ],
      };
      const weeks = () =>
        fake.callWS.mock.calls.filter(
          ([message]) => message.type === "spook/xray/always_on",
        );
      return { ...fake, weeks };
    };

    it("draws the seven lows with always on, and its kWh a day", async () => {
      const { hass, page } = withWeek();
      const { wrapper } = await mountPanel(hass, page);
      await flushPromises();

      const part = wrapper.find(
        "[data-xray-focus-power] [data-xray-focus-always-on]",
      );
      expect(part.find("[data-xray-focus-always-on-value]").text()).toContain(
        "42",
      );
      expect(part.find("[data-xray-focus-always-on-value]").text()).toContain(
        said("energy.always_on.kwh_a_day", { value: "1.0" }),
      );
      expect(part.findAll("[data-xray-focus-always-on-days] li")).toHaveLength(
        7,
      );
      expect(part.find("[data-xray-focus-always-on-line]").exists()).toBe(true);
      expect(part.find("[data-xray-focus-always-on-said]").text()).toBe(
        said("focus.power.always_on.said", {
          low: "41 W",
          high: "43 W",
          kwh: said("energy.always_on.kwh_a_day", { value: "1.0" }),
        }),
      );
      // The days at always on are drawn full: four of the seven.
      expect(part.findAll("[data-at-median]")).toHaveLength(4);
      // The side says it too, from the same answer.
      expect(wrapper.find('[data-xray-know="always_on"]').text()).toContain(
        said("focus.power.side_always_on", { value: "42 W" }),
      );
    });

    it("says one value once, and under 0.1 kWh in the sentence", async () => {
      const { hass, page } = withWeek({
        watts: 3,
        kwh_a_day: 0.07,
        lows: [3, 3, 3, 3, 3, 3, 3],
      });
      const { wrapper } = await mountPanel(hass, page);
      await flushPromises();

      expect(wrapper.find("[data-xray-focus-always-on-said]").text()).toBe(
        said("focus.power.always_on.said_same", {
          low: "3 W",
          kwh: said("focus.power.always_on.under_tenth"),
        }),
      );
    });

    it("says nothing a day, and has no side row, for 0 W", async () => {
      const { hass, page } = withWeek({
        watts: 0,
        kwh_a_day: 0,
        lows: [0, 0, 0, 0, 0, 0, 0],
      });
      const { wrapper } = await mountPanel(hass, page);
      await flushPromises();

      expect(wrapper.find("[data-xray-focus-always-on-value]").text()).toBe(
        "0W",
      );
      expect(wrapper.find("[data-xray-focus-always-on-said]").text()).toBe(
        said("focus.power.always_on.said_zero"),
      );
      expect(wrapper.find('[data-xray-know="always_on"]').exists()).toBe(false);
    });

    it("has no side row without a number, and asks the week once", async () => {
      const { hass, weeks, page } = withWeek({
        watts: null,
        kwh_a_day: null,
        reason: "gaps",
      });
      const { wrapper } = await mountPanel(hass, page);
      await flushPromises();

      expect(wrapper.find("[data-xray-focus-always-on]").exists()).toBe(true);
      expect(wrapper.find('[data-xray-know="always_on"]').exists()).toBe(false);
      expect(weeks()).toHaveLength(1);
    });

    it("says why it cannot tell yet, in words, with no line", async () => {
      const { hass, page } = withWeek({
        watts: null,
        kwh_a_day: null,
        lows: [0, 58, 0, 61, 0, 0, 60],
        reason: "unsteady",
      });
      const { wrapper } = await mountPanel(hass, page);
      await flushPromises();

      const part = wrapper.find("[data-xray-focus-always-on]");
      expect(part.find("[data-xray-focus-always-on-value]").text()).toBe(
        said("focus.power.always_on.cannot_tell"),
      );
      expect(part.find("[data-xray-focus-always-on-line]").exists()).toBe(
        false,
      );
      expect(part.find("[data-xray-focus-always-on-said]").text()).toBe(
        said("energy.always_on.reason.unsteady_range", {
          low: "0 W",
          high: "61 W",
        }),
      );
    });

    it("says it is meant to be on, and asks the week again on the tick", async () => {
      const { hass, callWS, tickXray, weeks, page } = withWeek();
      const { wrapper } = await mountPanel(hass, page);
      await flushPromises();
      const asked = weeks().length;

      const toggle = wrapper.find(
        "[data-xray-focus-always-on-meant] [role=switch]",
      );
      expect(toggle.attributes("aria-checked")).toBe("false");
      await toggle.trigger("click");
      await flushPromises();

      expect(callWS).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "spook/xray/always_on_meant",
          device_id: "climate",
          meant: true,
        }),
      );

      // The switch waits for the week that says so.
      tickXray({ changed: ["energy"], areas: [] });
      await flushPromises();
      expect(weeks().length).toBeGreaterThan(asked);
      expect(
        wrapper
          .find("[data-xray-focus-always-on-meant] [role=switch]")
          .attributes("aria-checked"),
      ).toBe("true");
      expect(
        wrapper.find("[data-xray-focus-always-on-meant]").text(),
      ).toContain(said("focus.power.always_on.meant_on"));
    });

    it("leaves the switch where Spook holds it when it is refused", async () => {
      const { hass, state, page } = withWeek();
      state.refuseXrayAlwaysOnMeant = {
        code: "not_found",
        message: "Not there.",
      };
      const { wrapper } = await mountPanel(hass, page);
      await flushPromises();

      const toggle = () =>
        wrapper.find("[data-xray-focus-always-on-meant] [role=switch]");
      await toggle().trigger("click");
      await flushPromises();
      expect(toggle().attributes("aria-checked")).toBe("false");
    });

    it("keeps the switch where the week holds it until the week comes", async () => {
      const { hass, state, weeks, page } = withWeek();
      let release = () => {};
      state.holdXrayAlwaysOnMeant = new Promise((resolve) => {
        release = resolve;
      });
      const { wrapper } = await mountPanel(hass, page);
      await flushPromises();
      const asked = weeks().length;

      const toggle = () =>
        wrapper.find("[data-xray-focus-always-on-meant] [role=switch]");
      await toggle().trigger("click");
      await flushPromises();

      // Busy, and still what the last week said: not what was asked.
      expect(toggle().attributes("aria-checked")).toBe("false");
      expect(toggle().attributes("disabled")).toBeDefined();
      expect(
        wrapper.find("[data-xray-focus-always-on-meant]").text(),
      ).toContain(said("focus.power.always_on.meant_off"));

      release();
      await flushPromises();
      expect(weeks().length).toBeGreaterThan(asked);
      expect(toggle().attributes("aria-checked")).toBe("true");
      expect(toggle().attributes("disabled")).toBeUndefined();
    });

    it("stops waiting on the next week, and says when Spook keeps it on", async () => {
      const { hass, state, callWS, page } = withWeek({ meant_on: true });
      state.keptMeantOn = ["climate"];
      const { wrapper } = await mountPanel(hass, page);
      await flushPromises();

      const toggle = () =>
        wrapper.find("[data-xray-focus-always-on-meant] [role=switch]");
      expect(toggle().attributes("aria-checked")).toBe("true");
      await toggle().trigger("click");
      await flushPromises();

      expect(callWS).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "spook/xray/always_on_meant",
          device_id: "climate",
          meant: false,
        }),
      );
      // The week after it still says on: the switch shows that, and is done.
      expect(toggle().attributes("aria-checked")).toBe("true");
      expect(toggle().attributes("disabled")).toBeUndefined();
      expect(wrapper.find("[data-xray-focus-always-on-kept]").text()).toBe(
        said("focus.power.always_on.meant_kept"),
      );
      expect(
        wrapper.find("[data-xray-focus-always-on-meant]").text(),
      ).not.toContain(said("focus.power.always_on.meant_on"));
    });

    it("stops waiting when no week comes", async () => {
      vi.useFakeTimers({
        toFake: [
          "setInterval",
          "clearInterval",
          "setTimeout",
          "clearTimeout",
          "Date",
        ],
      });
      vi.setSystemTime(new Date("2026-12-05T12:20:00Z"));
      const { hass, state, page } = withWeek();
      state.holdXrayAlwaysOnMeant = new Promise(() => {});
      const { wrapper } = await mountPanel(hass, page);
      await flushPromises();

      const toggle = () =>
        wrapper.find("[data-xray-focus-always-on-meant] [role=switch]");
      await toggle().trigger("click");
      await flushPromises();
      expect(toggle().attributes("disabled")).toBeDefined();

      vi.advanceTimersByTime(30_000);
      await flushPromises();
      expect(toggle().attributes("disabled")).toBeUndefined();
      expect(toggle().attributes("aria-checked")).toBe("false");
      expect(wrapper.find("[data-xray-focus-always-on-kept]").exists()).toBe(
        false,
      );
    });

    describe("a command that answers after the wait gave up", () => {
      /** Flips, gives up after 30 seconds, and flips again: both held. */
      const flipTwice = async () => {
        vi.useFakeTimers({
          toFake: [
            "setInterval",
            "clearInterval",
            "setTimeout",
            "clearTimeout",
            "Date",
          ],
        });
        vi.setSystemTime(new Date("2026-12-05T12:20:00Z"));
        const fake = withWeek();
        const releases: (() => void)[] = [];
        const hold = () => {
          fake.state.holdXrayAlwaysOnMeant = new Promise((resolve) => {
            releases.push(resolve);
          });
        };
        const { wrapper } = await mountPanel(fake.hass, fake.page);
        await flushPromises();

        const toggle = () =>
          wrapper.find("[data-xray-focus-always-on-meant] [role=switch]");
        hold();
        await toggle().trigger("click");
        await flushPromises();
        vi.advanceTimersByTime(30_000);
        await flushPromises();
        expect(toggle().attributes("disabled")).toBeUndefined();

        hold();
        await toggle().trigger("click");
        await flushPromises();
        expect(toggle().attributes("disabled")).toBeDefined();

        const [first, second] = releases as [() => void, () => void];
        return { ...fake, toggle, first, second };
      };

      it("leaves the newer flip waiting when the first one fails late", async () => {
        const { state, toggle, first, second } = await flipTwice();

        state.refuseXrayAlwaysOnMeant = {
          code: "not_found",
          message: "Not there.",
        };
        first();
        await flushPromises();
        expect(toggle().attributes("disabled")).toBeDefined();

        // The newer flip keeps its own wait, and ends on its own week.
        state.refuseXrayAlwaysOnMeant = undefined;
        second();
        await flushPromises();
        expect(toggle().attributes("disabled")).toBeUndefined();
        expect(toggle().attributes("aria-checked")).toBe("true");
      });

      it("leaves the newer flip waiting when the first one succeeds late", async () => {
        const { toggle, first, second, tickXray } = await flipTwice();

        first();
        await flushPromises();
        tickXray({ changed: ["energy"], areas: [] });
        await flushPromises();
        expect(toggle().attributes("disabled")).toBeDefined();

        second();
        await flushPromises();
        expect(toggle().attributes("disabled")).toBeUndefined();
        expect(toggle().attributes("aria-checked")).toBe("true");
      });
    });

    it("asks the week again every ten minutes, and stops on leaving", async () => {
      const { hass, weeks, page } = withWeek();
      const { wrapper } = await mountPanel(hass, page);
      await flushPromises();
      const asked = weeks().length;

      vi.advanceTimersByTime(ALWAYS_ON_EVERY - 1);
      await flushPromises();
      expect(weeks()).toHaveLength(asked);

      vi.advanceTimersByTime(1);
      await flushPromises();
      expect(weeks()).toHaveLength(asked + 1);

      wrapper.unmount();
      vi.advanceTimersByTime(ALWAYS_ON_EVERY * 2);
      await flushPromises();
      expect(weeks()).toHaveLength(asked + 1);
    });

    it("asks the week only for a device with a counted meter", async () => {
      const counted = withWeek();
      await mountPanel(counted.hass, counted.page);
      await flushPromises();
      expect(counted.weeks()).not.toHaveLength(0);

      const notCounted = withWeek();
      notCounted.state.xrayEnergy = {
        ...notCounted.state.xrayEnergy,
        meters: [],
        sensors: notCounted.state.xrayEnergy.sensors.map((sensor) => ({
          ...sensor,
          counted: false,
        })),
      };
      const { wrapper } = await mountPanel(notCounted.hass, notCounted.page);
      await flushPromises();
      expect(wrapper.find("[data-xray-focus-power]").exists()).toBe(true);
      expect(wrapper.find("[data-xray-focus-always-on]").exists()).toBe(false);
      expect(notCounted.weeks()).toHaveLength(0);
    });
  });

  it("offers the energy dashboard under the Energy lens only", async () => {
    const rooms = withPower();
    const { wrapper } = await mountPanel(rooms.hass, rooms.page);
    await flushPromises();
    expect(wrapper.find("[data-xray-open-energy]").exists()).toBe(false);
    wrapper.unmount();

    const energy = withPower("?lens=energy");
    const { wrapper: energyPage } = await mountPanel(energy.hass, energy.page);
    await flushPromises();
    expect(energyPage.find("[data-xray-open-energy]").exists()).toBe(true);
    expect(energyPage.find("[data-xray-focus-power]").exists()).toBe(true);
  });
});

describe("what a device on a router's way is", () => {
  // A television on the Wi-Fi of an access point, on a switch, on the
  // gateway: what each is on this way, whatever its entities are.
  const way = [
    { protocol: "wifi" },
    { protocol: "wired" },
    { protocol: "wired" },
  ];

  it("says the end of a Wi-Fi hop is an access point", () => {
    expect(routeRole(way, 1)).toBe("access_point");
  });

  it("says nothing of Mikrotik's end of a Wi-Fi hop: router or CAPsMAN", () => {
    // With CAPsMAN the client is on an access point the router manages,
    // and the link still ends at the router: no telling which.
    expect(
      routeRole([{ protocol: "wifi", source: "mikrotik" }], 1),
    ).toBeUndefined();
  });

  it("says a device between two cable hops is a switch", () => {
    expect(routeRole(way, 2)).toBe("switch");
    // A cable in and the air out, like a repeater on a cable: no switch.
    expect(routeRole([{ protocol: "wired" }, { protocol: "wifi" }], 1)).toBe(
      undefined,
    );
  });

  it("says nothing of the last end of a cable: that is no proof of a router", () => {
    // UniFi ends a way at a switch that tells no uplink, as at its gateway.
    expect(routeRole(way, 3)).toBeUndefined();
    expect(routeRole([{ protocol: "wired" }], 1)).toBeUndefined();
  });

  it("says nothing of the device itself, or of a mesh of radios", () => {
    expect(routeRole(way, 0)).toBeUndefined();
    expect(routeRole([{ protocol: "zigbee" }], 1)).toBeUndefined();
  });
});

describe("the icons of a way", () => {
  // Every device here reads as a sensor by its entities.
  const device = (id: string): RouteNode => ({
    address: id,
    name: id,
    stop: {
      id,
      device: { kind: "device", domain: "sensor" },
    } as unknown as RouteNode["stop"],
  });
  const fritz: RouteNode = { address: "Box", name: "Box", stop: undefined };
  const zigbeeNode: RouteNode = {
    address: "0x1234",
    name: "0x1234",
    stop: undefined,
  };
  const between = (
    from: RouteNode,
    to: RouteNode,
    protocol: string,
  ): RouteHop => ({ from, to, protocol }) as RouteHop;

  const way = [
    between(device("tv"), device("ap"), "wifi"),
    between(device("ap"), device("switch"), "wired"),
    between(device("switch"), device("gateway"), "wired"),
  ];

  it("draws an access point and a switch, not their entities", () => {
    expect(routeNodeIcon(way, 1, "tv")).toBe(ACCESS_POINT_ICON);
    expect(routeNodeIcon(way, 2, "tv")).toBe(NETWORK_SWITCH_ICON);
    // The end of the way keeps its own: nothing proves it is the router.
    expect(routeNodeIcon(way, 3, "tv")).toBe("i-mdi-eye-outline");
  });

  it("keeps the picked device its own icon, wherever it is on the way", () => {
    expect(routeNodeIcon(way, 0, "tv")).toBe("i-mdi-eye-outline");
    expect(routeNodeIcon(way, 2, "switch")).toBe("i-mdi-eye-outline");
  });

  it("draws a node a router names by its network, by name", () => {
    const toBox = [between(device("tv"), fritz, "wifi")];

    expect(routeNodeIcon(toBox, 1, "tv")).toBe("i-mdi-wifi");
    expect(routerNamed(toBox, 1)).toBe(true);
  });

  it("says in words what the icon shows, for a screen reader", () => {
    // The hop from the TV ends at the access point, and so on up.
    expect(routeRoleSentence(way, 0, "tv", t)).toBe(
      'xray.focus.route.role.access_point {"device":"ap"}',
    );
    expect(routeRoleSentence(way, 1, "tv", t)).toBe(
      'xray.focus.route.role.switch {"device":"switch"}',
    );
    expect(routeRoleSentence(way, 2, "tv", t)).toBe("");
    // The picked device keeps its own: no role said of it either.
    expect(routeRoleSentence(way, 1, "switch", t)).toBe("");
    // No role, nothing to say.
    expect(
      routeRoleSentence(
        [between(device("lamp"), zigbeeNode, "zigbee")],
        0,
        "lamp",
        t,
      ),
    ).toBe("");
  });

  it("draws any other node without a device as a question, by address", () => {
    const toNode = [between(device("lamp"), zigbeeNode, "zigbee")];

    expect(routeNodeIcon(toNode, 1, "lamp")).toBe("i-mdi-help");
    expect(routerNamed(toNode, 1)).toBe(false);
  });
});

describe("a device nothing in Home Assistant connects through", () => {
  const passing = { passes_on: true };

  it("says so plainly when its network passes nothing on over it", () => {
    expect(aloneSentence(undefined, 0, t)).toBe("xray.focus.side.alone");
    expect(aloneSentence({ passes_on: false }, 0, t)).toBe(
      "xray.focus.side.alone",
    );
  });

  it("says whose sense it is, and who is on it, for an access point", () => {
    // Five on it or behind it, with or without a device.
    expect(aloneSentence(passing, 5, t)).toBe(
      'xray.focus.side.alone_network {"count":5}',
    );
  });

  it("still never says nothing connects when the network passes on uncounted", () => {
    expect(aloneSentence(passing, 0, t)).toBe(
      "xray.focus.side.alone_passes_on",
    );
    // A gateway at the end of the cable: its network cannot say how many.
    expect(aloneSentence(passing, undefined, t)).toBe(
      "xray.focus.side.alone_passes_on",
    );
  });
});

describe("the page of a device under Problems", () => {
  const overviewDevice = (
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
    domain: null,
    integration_name: null,
    battery_low: false,
    area_inherited: false,
    area_from_whole: false,
    icon: null,
    twin_of: null,
    ...overrides,
  });

  const REPAIR = "spook.automation_unknown_device_references_automation.hall";

  /**
   * The climate sensor is a twin of the sensor that leads it, in the living
   * room. Problems says the leader is not reachable, and names it in a repair.
   */
  const withLook = () => {
    const fake = withFocus(climate);
    fake.state.xray = xrayOverview({
      areas: [
        {
          id: "living",
          name: "Living room",
          floor: null,
          icon: null,
          outside: false,
          outside_from: null,
          devices: ["leader"],
        },
      ],
      devices: [
        overviewDevice("leader"),
        overviewDevice("climate", { twin_of: "leader" }),
      ],
    });
    fake.state.xrayProblems = problemsAnswer({
      devices: {
        leader: {
          name: "Climate sensor",
          area: "living",
          mark: "unreachable",
          unreachable: { at: "2026-12-07T07:20:00Z", exact: true },
          low: null,
          on_battery: false,
          repairs: [REPAIR],
        },
      },
      repairs: {
        [REPAIR]: {
          domain: "spook",
          issue_id: REPAIR.slice("spook.".length),
          spook: true,
          issue_domain: "automation",
          severity: "warning",
          translation_key: null,
          placeholders: {},
          created: "2026-12-07T07:00:00Z",
          placed_by: "named",
          owner: { kind: "entity", id: "automation.hall" },
          names: ["leader"],
          gone: [],
          gone_kinds: {},
          devices: ["leader"],
          areas: ["living"],
          floors: [],
          link: "/config/repairs",
        },
      },
    });
    return fake;
  };

  const problemAsks = (fake: ReturnType<typeof withLook>) =>
    fake.callWS.mock.calls.filter(
      ([message]) => message.type === "spook/xray/problems",
    );

  it("says what wants a look about it, read as its leader, with the repairs that name it", async () => {
    const fake = withLook();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/device/climate?lens=problems",
    );

    const look = wrapper.find("[data-xray-focus-look]");
    expect(
      look
        .find("[data-xray-focus-look-device]")
        .attributes("data-xray-focus-look-device"),
    ).toBe("unreachable");
    expect(look.find("[data-xray-focus-look-repair]").attributes("href")).toBe(
      "/config/repairs?historyBack=1",
    );
    // The whole home: a repair that names it can sit in another room.
    expect(problemAsks(fake)[0]?.[0]).toEqual({
      type: "spook/xray/problems",
    });
    // The page stays under Problems.
    expect(
      wrapper.find("[data-xray-lens=problems]").attributes("aria-current"),
    ).toBe("page");
  });

  it("asks Problems nothing under Rooms", async () => {
    const fake = withLook();
    const { wrapper } = await mountPanel(fake.hass, "/xray/device/climate");

    expect(wrapper.find("[data-xray-focus-look]").exists()).toBe(false);
    expect(problemAsks(fake)).toHaveLength(0);
  });

  it("asks again on a tick of the repairs, and says the repair it came from", async () => {
    const fake = withLook();
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/device/climate?lens=problems&repair=${REPAIR}`,
    );
    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(true);
    const first = problemAsks(fake).length;

    fake.tick({ changed: ["problems"], areas: [] });
    await flushPromises();

    expect(problemAsks(fake).length).toBeGreaterThan(first);
  });

  it("says the repair it came from when the address gains it, on the page already open", async () => {
    const fake = withLook();
    const { wrapper, router } = await mountPanel(
      fake.hass,
      "/xray/device/climate?lens=problems",
    );
    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(false);

    await router.push(`/xray/device/climate?lens=problems&repair=${REPAIR}`);
    await flushPromises();
    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(true);

    await router.back();
    await flushPromises();
    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(false);
  });

  it("marks the repair it came from, first, and says so in words", async () => {
    const fake = withLook();
    const answer = fake.state.xrayProblems;
    const OTHER = "spook.automation_other";
    answer.repairs = {
      [OTHER]: { ...answer.repairs[REPAIR]!, issue_id: "automation_other" },
      [REPAIR]: answer.repairs[REPAIR]!,
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/device/climate?lens=problems&repair=${REPAIR}`,
    );

    const rows = wrapper.findAll("[data-xray-focus-look-repair]");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.attributes("data-came-from")).toBeDefined();
    expect(rows[0]!.find("[data-xray-came-from-note]").text()).toContain(
      "xray.from_repair.this_one",
    );
    expect(rows[1]!.attributes("data-came-from")).toBeUndefined();
  });

  it("says when it could not read what wants a look, and tries again", async () => {
    const fake = withLook();
    fake.state.refuseXrayProblems = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/device/climate?lens=problems",
    );

    const failed = wrapper.find("[data-xray-focus-look-problem]");
    expect(failed.text()).toContain("xray.focus.look.failed");

    fake.state.refuseXrayProblems = undefined;
    await failed.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(wrapper.find("[data-xray-focus-look-problem]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-focus-look]").exists()).toBe(true);
  });

  it("asks Problems once when it was opened from a repair", async () => {
    const fake = withLook();
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/device/climate?lens=problems&repair=${REPAIR}`,
    );

    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-focus-look]").exists()).toBe(true);
    expect(problemAsks(fake)).toHaveLength(1);
  });

  it("says a failed repair read under Problems when the device has no row of its own", async () => {
    const fake = withLook();
    fake.state.xray = {
      ...fake.state.xray,
      devices: fake.state.xray.devices.filter(
        (device) => device.id !== "climate",
      ),
    };
    fake.state.refuseXrayProblems = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/device/climate?lens=problems&repair=${REPAIR}`,
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-focus-look-problem]").exists()).toBe(false);
    expect(wrapper.findAll("[data-xray-from-repair-problem]")).toHaveLength(1);
  });

  it("keeps the repair and the way back to it when the device is not there", async () => {
    const fake = withLook();
    const faked = fake.callWS.getMockImplementation()!;
    fake.callWS.mockImplementation((async (
      message: Record<string, unknown>,
    ) => {
      if (message.type === "spook/xray/focus") {
        throw { code: "not_found", message: "There is no device." };
      }
      return faked(message);
    }) as typeof faked);
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/device/climate?lens=problems&repair=${REPAIR}`,
    );
    await flushPromises();

    const missing = wrapper.find("[data-xray-missing]");
    expect(missing.exists()).toBe(true);
    expect(
      missing.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?repair=${REPAIR}`);
  });

  it("keeps the repair it came from under What uses too", async () => {
    const fake = withLook();
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/device/climate?lens=who_uses&repair=${REPAIR}`,
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-impact]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(true);
    expect(
      wrapper.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?repair=${REPAIR}`);
    expect(
      wrapper
        .find("[data-xray-impact-side] [data-xray-from-repair-side]")
        .exists(),
    ).toBe(true);
  });

  it("keeps What is gone beside What uses when its own read fails", async () => {
    const fake = withLook();
    fake.state.xrayProblems.repairs[REPAIR]!.gone = ["light.gone"];
    fake.state.xrayProblems.repairs[REPAIR]!.gone_kinds = {
      "light.gone": "entity",
    };
    fake.state.refuseXrayImpact = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/device/climate?lens=who_uses&repair=${REPAIR}`,
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-impact-side]").exists()).toBe(false);
    expect(
      wrapper.find('[data-xray-from-repair-gone="light.gone"]').exists(),
    ).toBe(true);
  });

  it("keeps the bar above the page when the page's own read fails", async () => {
    const fake = withLook();
    fake.state.refuseXray = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/device/climate?lens=problems&repair=${REPAIR}`,
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-problem]").exists()).toBe(true);
    expect(
      wrapper.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?repair=${REPAIR}`);
  });

  it("says the repair read failed too, with its own Try again, when both reads fail", async () => {
    const fake = withLook();
    fake.state.refuseXray = { code: "unknown_error", message: "Nope" };
    fake.state.refuseXrayProblems = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/device/climate?lens=problems&repair=${REPAIR}`,
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-problem]").exists()).toBe(true);
    const failed = wrapper.find("[data-xray-from-repair-problem]");
    expect(failed.exists()).toBe(true);

    fake.state.refuseXrayProblems = undefined;
    await failed.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(
      wrapper.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?repair=${REPAIR}`);
  });

  it("puts no empty side beside a failed What uses without a repair", async () => {
    const fake = withLook();
    fake.state.refuseXrayImpact = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/device/climate?lens=who_uses",
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-impact-repair-side]").exists()).toBe(false);
  });

  it("keeps the repair when Its way home opens the same device under Rooms", async () => {
    const fake = withLook();
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/device/climate?lens=who_uses&repair=${REPAIR}`,
    );
    await flushPromises();

    const href = wrapper
      .find("[data-xray-impact-way-home]")
      .attributes("href")!;
    expect(href).toContain(`repair=${encodeURIComponent(REPAIR)}`);
    expect(href).not.toContain("lens=");
  });

  it("says when it could not read the repair it came from under Rooms and What uses, and tries again", async () => {
    for (const lens of ["rooms", "who_uses"]) {
      const fake = withLook();
      fake.state.refuseXrayProblems = {
        code: "unknown_error",
        message: "Nope",
      };
      const { wrapper } = await mountPanel(
        fake.hass,
        `/xray/device/climate?lens=${lens}&repair=${REPAIR}`,
      );
      await flushPromises();

      const failed = wrapper.findAll("[data-xray-from-repair-problem]");
      expect(failed).toHaveLength(1);
      expect(failed[0]!.text()).toContain("xray.from_repair.failed");
      // The device's own look stays under Problems.
      expect(wrapper.find("[data-xray-focus-look-problem]").exists()).toBe(
        false,
      );

      fake.state.refuseXrayProblems = undefined;
      await failed[0]!.find("[data-xray-retry]").trigger("click");
      await flushPromises();

      expect(wrapper.find("[data-xray-from-repair-problem]").exists()).toBe(
        false,
      );
      expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(true);
      wrapper.unmount();
    }
  });

  it("says nothing when nothing wants a look", async () => {
    const fake = withLook();
    fake.state.xrayProblems = problemsAnswer();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/device/climate?lens=problems",
    );

    expect(wrapper.find("[data-xray-focus-look]").exists()).toBe(false);
  });
});

describe("Open in VS Code on the page of an entity", () => {
  const SAVED = { kind: "automation", key: "1700000000000" } as const;

  const pageOf = async (entityId: string) => {
    const fake = withFocus(() =>
      focusOf({
        entity: {
          entity_id: entityId,
          name: "Hallway lights",
          domain: entityId.split(".")[0]!,
        } as XrayFocus["entity"],
      }),
    );
    fake.state.savedDocuments = { "automation.hall": SAVED };
    fake.hass.user = { id: "me", name: "Me", is_admin: true };
    const { wrapper } = await mountPanel(fake.hass, `/xray/entity/${entityId}`);
    await flushPromises();

    const asked = (type: string) =>
      fake.callWS.mock.calls
        .map(([message]) => message)
        .filter((message) => message.type === type);
    return { wrapper, asked };
  };

  it("opens the automation the page is about", async () => {
    const { wrapper, asked } = await pageOf("automation.hall");
    expect(asked("spook/editor/saved_documents")).toEqual([
      { type: "spook/editor/saved_documents", ids: ["automation.hall"] },
    ]);

    await wrapper.find("[data-xray-in-vscode]").trigger("click");
    await flushPromises();

    expect(asked("spook/editor/handoff")).toEqual([
      { type: "spook/editor/handoff", ...SAVED },
    ]);
    expect(document.querySelector("[data-open-in-vscode]")).not.toBeNull();
  });

  it("offers nothing for a script from YAML files", async () => {
    const { wrapper } = await pageOf("script.door");

    expect(wrapper.find("[data-xray-in-vscode]").exists()).toBe(false);
  });

  it("does not ask about anything else", async () => {
    const { wrapper, asked } = await pageOf("light.hall");

    expect(wrapper.find("[data-xray-landing]").exists()).toBe(true);
    expect(asked("spook/editor/saved_documents")).toEqual([]);
  });
});
