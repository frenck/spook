/** X-ray on one thing: the walk home, what it says, and the page. */
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import type {
  XrayFocus,
  XrayFocusDevice,
  XrayFocusOther,
} from "@spook/shared/websocket/xray-focus";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import type { XrayEvent } from "@spook/shared/websocket/xray-subscribe";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { focusTickMatters } from "../src/composables/xray-focus";
import { readFocus } from "../src/xray-focus";
import {
  momentWords,
  sinceWords,
  stopSentence,
  walkSummary,
  type FocusNames,
} from "../src/xray-focus-words";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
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
      },
      {
        kind: "through",
        from: "plug",
        to: "coordinator",
        area: area("utility", "Utility room"),
        floor: null,
        area_inherited: false,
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
      },
      {
        kind: "same_thing",
        from: "bridge",
        to: "client",
        area: area("living", "Living room"),
        floor: null,
        area_inherited: true,
      },
      {
        kind: "through",
        from: "client",
        to: "ap",
        area: area("hallway", "Hallway"),
        floor: null,
        area_inherited: false,
      },
      {
        kind: "through",
        from: "ap",
        to: "gateway",
        area: area("utility", "Utility room"),
        floor: null,
        area_inherited: false,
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
        devices: [],
      },
      { id: "hallway", name: "Hallway", floor: null, icon: null, devices: [] },
      {
        id: "utility",
        name: "Utility room",
        floor: null,
        icon: null,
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
  const tick = (event: XrayEvent) => {
    const call = subscribe.mock.calls
      .filter(([, message]) => message.type === "spook/xray/subscribe")
      .pop();
    (call?.[0] as ((event: XrayEvent) => void) | undefined)?.(event);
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

  it("asks for an entity by its ID", async () => {
    const { hass, asks } = withFocus(climate);
    await mountPanel(hass, "/xray/entity/sensor.climate_temperature");

    expect(asks()[0]?.[0]).toEqual({
      type: "spook/xray/focus",
      entity_id: "sensor.climate_temperature",
    });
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
