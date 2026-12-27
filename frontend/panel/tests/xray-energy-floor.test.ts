/**
 * One floor through the Energy lens: its rooms, and what they add up to.
 * Never measured per floor: the floors and what is on none add up to what
 * the rooms add up to, which is what the meters place.
 */
import type { HassEntity } from "@spook/shared/hass";
import type {
  XrayAlwaysOn,
  XrayAlwaysOnAnswer,
} from "@spook/shared/websocket/xray-always-on";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { homeOfFloor, readHome, type Home } from "../src/xray";
import { readAlwaysOnHome } from "../src/xray-always-on";
import { addUp, alwaysOnFloor, energyFloor } from "../src/xray-energy-floor";
import { readEnergyHome, type EnergyHome } from "../src/xray-energy-home";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});
enableAutoUnmount(afterEach);

const device = (id: string): XrayDevice => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  kind: "device",
  integration: "test",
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
});

const power = (entityId: string, state: string): HassEntity => ({
  entity_id: entityId,
  state,
  attributes: { unit_of_measurement: "W", device_class: "power" },
  last_changed: "2026-12-05T13:20:00Z",
  last_updated: "2026-12-05T13:20:00Z",
});

const meter = (name: string, area: string): XrayEnergy["meters"][number] => ({
  energy: `sensor.${name}_energy`,
  power: `sensor.${name}_power`,
  name: null,
  included_in: null,
  energy_only: false,
  minus_now: [],
  device: name,
  area,
});

const sensor = (
  name: string,
  area: string,
  overrides: Partial<XrayEnergy["sensors"][number]> = {},
): XrayEnergy["sensors"][number] => ({
  entity_id: `sensor.${name}_power`,
  kind: "power",
  device: name,
  area,
  counted: true,
  source: false,
  statistics: true,
  ...overrides,
});

/**
 * Downstairs the oven in the kitchen and the boiler in the cupboard, and a
 * hallway where nothing measures. Upstairs the washer in the laundry, and
 * a plug in the bathroom that is not on the energy dashboard. The shed is
 * on no floor, its pump measures.
 */
const ENERGY: XrayEnergy = {
  set_up: true,
  sources: [
    {
      type: "grid",
      name: null,
      power: "sensor.grid_power",
      power_flows: {},
      energy: { from_grid: "sensor.grid_import" },
      device: null,
      area: null,
    },
  ],
  meters: [
    meter("oven", "kitchen"),
    meter("boiler", "cupboard"),
    meter("washer", "laundry"),
    meter("pump", "shed"),
  ],
  sensors: [
    sensor("oven", "kitchen"),
    sensor("boiler", "cupboard"),
    sensor("washer", "laundry"),
    sensor("pump", "shed"),
    sensor("plug", "bathroom", { counted: false }),
  ],
  devices: Object.fromEntries(
    ["oven", "boiler", "washer", "pump", "plug"].map((id) => [
      id,
      { its_power: [`sensor.${id}_power`], energy: [] },
    ]),
  ),
};

const STATES: Record<string, HassEntity> = Object.fromEntries(
  [
    power("sensor.grid_power", "2000"),
    power("sensor.oven_power", "400"),
    power("sensor.boiler_power", "200"),
    power("sensor.washer_power", "600"),
    power("sensor.pump_power", "100"),
    power("sensor.plug_power", "15"),
  ].map((state) => [state.entity_id, state]),
);

const TODAY: XrayEnergyToday = {
  set_up: true,
  statistics: true,
  since: "2026-12-05T00:00:00+01:00",
  until: "2026-12-05T13:15:00+01:00",
  home: 10,
  home_missing: [],
  placed: 7,
  placed_at_least: true,
  not_placed: 3,
  over: false,
  meters: {},
  areas: [
    { area: "kitchen", value: 3, at_least: false, parts_over: false },
    { area: "cupboard", value: 1, at_least: true, parts_over: false },
    { area: "laundry", value: 2, at_least: false, parts_over: false },
    { area: "shed", value: 1, at_least: false, parts_over: false },
  ],
  devices: {},
  sensors: {},
  always_on_kwh: null,
};

const AREAS = [
  ["kitchen", "Kitchen", "down", ["oven"]],
  ["cupboard", "Meter cupboard", "down", ["boiler"]],
  ["hallway", "Hallway", "down", ["lamp"]],
  ["laundry", "Laundry", "up", ["washer"]],
  ["bathroom", "Bathroom", "up", ["plug"]],
  ["shed", "Shed", null, ["pump"]],
] as const;

const overview = (): XrayOverview =>
  xrayOverview({
    floors: [
      { id: "up", name: "Upstairs", level: 1, icon: null, areas: [] },
      { id: "down", name: "Ground floor", level: 0, icon: null, areas: [] },
      // Nothing on it yet.
      { id: "attic", name: "Attic", level: 2, icon: null, areas: [] },
    ].map((floor, position) => ({
      ...floor,
      position,
      outside: false,
      areas: AREAS.filter(([, , on]) => on === floor.id).map(([id]) => id),
    })),
    areas: AREAS.map(([id, name, floor, devices]) => ({
      id,
      name,
      floor,
      icon: null,
      outside: false,
      outside_from: null,
      devices: [...devices],
    })),
    devices: AREAS.flatMap(([, , , devices]) => devices).map(device),
    counts: {
      floors: 3,
      areas: AREAS.length,
      devices: 6,
      things: 6,
      entities: 6,
      hubs: 0,
      no_room: 0,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });

const house = () => {
  const fake = homeAssistant();
  fake.state.xray = overview();
  fake.state.xrayEnergy = structuredClone(ENERGY);
  fake.state.xrayEnergyToday = structuredClone(TODAY);
  fake.hass.states = { ...STATES };
  return fake;
};

/** The floors, and what is on none: the rooms of the home, each once. */
const everyRow = (home: Home, reading: EnergyHome) => {
  const rest = addUp(
    [...home.loose.map((area) => area.id), null].map((id) => {
      const room = reading.rooms.get(id)!;
      return { counted: room.counted, value: room.value, lower: room.atLeast };
    }),
  );
  return [...home.floors.map((floor) => energyFloor(reading, floor)), rest];
};

describe("what a floor adds up to", () => {
  it.each([
    ["now", undefined],
    ["today", TODAY],
  ] as const)(
    "adds up, over every floor and what is on none, to what is placed: %s",
    (when, today) => {
      const home = readHome(overview());
      const reading = readEnergyHome(
        home,
        overview(),
        ENERGY,
        when,
        STATES,
        today,
      );

      const rows = everyRow(home, reading);

      const total = rows.reduce((sum, row) => sum + (row.value ?? 0), 0);
      expect(total).toBe(reading.placed);
      // At least, the same way: a room that is, makes its floor so.
      expect(rows.some((row) => row.atLeast)).toBe(
        reading.placedAtLeast ||
          [...reading.rooms.values()].some((room) => room.atLeast),
      );
    },
  );

  it("is the sum of its tiles, with its part of the whole home", () => {
    const home = readHome(overview());
    const reading = readEnergyHome(home, overview(), ENERGY, "now", STATES);

    const down = energyFloor(reading, home.floors[1]!);

    expect(down.value).toBe(600);
    expect(down.atLeast).toBe(false);
    expect(down.share).toBe(0.3);
    expect(down.nothing.map((area) => area.name)).toEqual(["Hallway"]);
    expect(down.notCounted).toEqual({ sensors: 0, rooms: 0 });
    // The plug upstairs is not on the energy dashboard.
    expect(energyFloor(reading, home.floors[0]!).notCounted).toEqual({
      sensors: 1,
      rooms: 1,
    });
  });

  it("is at least when one of its rooms is", () => {
    const home = readHome(overview());
    const reading = readEnergyHome(
      home,
      overview(),
      ENERGY,
      "today",
      {},
      TODAY,
    );

    const down = energyFloor(reading, home.floors[1]!);

    expect(down.value).toBe(4);
    expect(down.atLeast).toBe(true);
  });

  it("is not known, and no part of the home, for an empty floor", () => {
    const home = readHome(overview());
    const reading = readEnergyHome(home, overview(), ENERGY, "now", STATES);

    const attic = energyFloor(
      reading,
      home.floors.find((floor) => floor.id === "attic")!,
    );

    expect(attic).toMatchObject({ value: null, atLeast: false, share: null });
  });

  it("is not known, never 0, when not one room on it has a number", () => {
    expect(
      addUp([
        { counted: true, value: null, lower: true },
        { counted: false, value: null, lower: false },
      ]),
    ).toEqual({ value: null, atLeast: true });
    // A room nothing counts in adds nothing, and takes nothing away.
    expect(addUp([{ counted: false, value: null, lower: false }])).toEqual({
      value: null,
      atLeast: false,
    });
  });
});

const alwaysOnAnswer = (watts: number | null): XrayAlwaysOnAnswer => ({
  watts,
  kwh_a_day: watts === null ? null : (watts * 24) / 1000,
  lows: [],
  reason: watts === null ? "unsteady" : null,
  from: null,
});

const ALWAYS_ON: XrayAlwaysOn = {
  set_up: true,
  statistics: true,
  days: [],
  home: alwaysOnAnswer(200),
  home_missing: [],
  placed: 90,
  not_placed: 110,
  part_missing: true,
  without_number: [],
  rooms: [
    { area: "kitchen", part_missing: false, ...alwaysOnAnswer(30) },
    { area: "cupboard", part_missing: false, ...alwaysOnAnswer(null) },
    { area: "laundry", part_missing: true, ...alwaysOnAnswer(10) },
    { area: "shed", part_missing: false, ...alwaysOnAnswer(50) },
  ],
  devices: [],
};

describe("what a floor never goes below", () => {
  it("adds up its rooms, a room that cannot tell a part missing", () => {
    const home = readHome(overview());
    const reading = readAlwaysOnHome(home, overview(), ENERGY, ALWAYS_ON);

    const [up, down] = home.floors.map((floor) =>
      alwaysOnFloor(reading, floor),
    );

    expect(down).toMatchObject({ value: 30, atLeast: true, share: 0.15 });
    expect(up).toMatchObject({ value: 10, atLeast: true, share: 0.05 });
  });
});

describe("the home cut down to one floor", () => {
  it("holds its rooms only, and nothing for a floor it does not have", () => {
    const home = readHome(overview());

    const down = homeOfFloor(home, "down")!;

    expect(down.floors.map((floor) => floor.id)).toEqual(["down"]);
    expect(down.loose).toEqual([]);
    expect(down.counts.areas).toBe(3);
    expect(homeOfFloor(home, "gone")).toBeUndefined();
  });
});

type Wrapper = Awaited<ReturnType<typeof mountPanel>>["wrapper"];

const floorSide = (wrapper: Wrapper) =>
  wrapper.find("aside[data-xray-energy-floor-side]");

describe("the page of one floor", () => {
  it("draws its rooms only, and what they add up to beside them", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=energy",
    );
    await flushPromises();

    for (const area of ["kitchen", "cupboard", "hallway"]) {
      expect(wrapper.find(`[data-xray-energy-room=${area}]`).exists()).toBe(
        true,
      );
    }
    expect(wrapper.find("[data-xray-energy-room=laundry]").exists()).toBe(
      false,
    );
    const side = floorSide(wrapper);
    expect(side.find("h2").text()).toBe("Ground floor");
    expect(side.find("[data-xray-energy-floor-total]").text()).toBe("600W");
    expect(side.find("[data-xray-energy-floor-share]").text()).toBe(
      '<component.spook.config_panel.xray.energy.floor.share_now {"share":30}>',
    );
    expect(side.find("[data-xray-energy-floor-nothing]").text()).toContain(
      "Hallway",
    );
    // The whole home's words are not the floor's.
    expect(wrapper.find("[data-xray-energy-side]").exists()).toBe(false);
  });

  it("keeps the share of a room of the whole home", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=energy",
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-energy-room=kitchen]").text()).toContain(
      '<component.spook.config_panel.xray.energy.tile.share_now {"share":20}>',
    );
  });

  it("says Today, at least when a room on it is", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=energy&energy=today",
    );
    await flushPromises();

    const total = floorSide(wrapper).find("[data-xray-energy-floor-total]");
    expect(total.text()).toContain("4.0");
    expect(total.find(".xray-energy-at-least").exists()).toBe(true);
  });

  it("leads back to the whole home, keeping the lens and what it shows", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=energy&energy=today",
    );
    await flushPromises();

    const crumb = wrapper.find("[data-xray-crumb]");
    expect(crumb.text()).toContain("Ground floor");
    expect(crumb.find("a").attributes("href")).toBe(
      "/xray?view=picture&lens=energy&energy=today",
    );
  });

  it("stays on the floor for every lens", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=energy",
    );
    await flushPromises();

    const lens = (name: string) =>
      wrapper.find(`[data-xray-lens=${name}]`).attributes("href");
    expect(lens("connections")).toBe(
      "/xray/floor/down?view=picture&lens=connections",
    );
    expect(lens("rooms")).toBe("/xray/floor/down?view=picture");
    expect(lens("problems")).toBe(
      "/xray/floor/down?view=picture&lens=problems",
    );
  });

  it("is led to from the whole home, keeping what Energy shows", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy&energy=today",
    );
    await flushPromises();

    const link = wrapper.find("[data-xray-floor-link=down]");
    expect(link.attributes("href")).toBe(
      "/xray/floor/down?view=picture&lens=energy&energy=today",
    );
    // Where it leads, in Energy's words: not how devices reach home.
    expect(link.attributes("aria-label")).toContain("xray.energy.floor.open");
  });

  it("says the floor is not there, for one the home does not have", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/gone?view=picture&lens=energy",
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-missing]").text()).toContain(
      "xray.energy.floor.missing_title",
    );
  });

  it.each([
    ["now", "energy", "data-xray-energy"],
    ["today", "energy&energy=today", "data-xray-energy"],
    ["always on", "energy&energy=always_on", "data-xray-always-on"],
  ])(
    "lists no meter in no room on a floor, on %s: it is on none",
    async (_when, lens, marked) => {
      const fake = house();
      // A heater with no room yet, whose meter counts.
      fake.state.xrayEnergy.meters.push({
        ...meter("heater", "kitchen"),
        area: null,
      });
      fake.state.xrayEnergy.sensors.push(
        sensor("heater", "kitchen", { area: null }),
      );
      fake.state.xrayEnergy.devices.heater = {
        its_power: ["sensor.heater_power"],
        energy: [],
      };
      fake.hass.states["sensor.heater_power"] = power(
        "sensor.heater_power",
        "50",
      );
      fake.state.xrayEnergyToday.areas.push({
        area: null,
        value: 1,
        at_least: false,
        parts_over: false,
      });
      fake.state.xrayAlwaysOn = {
        ...structuredClone(ALWAYS_ON),
        rooms: [
          ...ALWAYS_ON.rooms,
          { area: null, part_missing: false, ...alwaysOnAnswer(20) },
        ],
      };
      const { wrapper } = await mountPanel(
        fake.hass,
        `/xray/floor/down?view=list&lens=${lens}`,
      );
      await flushPromises();

      const keys = wrapper
        .findAll(`[${marked}-row]`)
        .map((row) => row.attributes(`${marked}-row`));
      expect(keys).not.toContain("");
      expect(keys).toContain("kitchen");

      // Nor a corner for it in the picture.
      const { wrapper: picture } = await mountPanel(
        fake.hass,
        `/xray/floor/down?view=picture&lens=${lens}`,
      );
      await flushPromises();
      expect(picture.find(".xray-corner").exists()).toBe(false);
      expect(picture.find(`[${marked}-room=kitchen]`).exists()).toBe(true);
    },
  );

  it("puts the floor's words beside the list too", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=list&lens=energy",
    );
    await flushPromises();

    expect(floorSide(wrapper).exists()).toBe(true);
    expect(wrapper.find("[data-xray-energy-side]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-energy-list]").text()).not.toContain(
      "Laundry",
    );
  });
});

describe("the focus on the page of one floor", () => {
  /** The home with the ground floor emptied into Upstairs, or removed. */
  const changed = (how: "empty" | "gone"): XrayOverview => {
    const home = overview();
    if (how === "gone") {
      home.floors = home.floors.filter((floor) => floor.id !== "down");
      home.areas = home.areas.map((area) =>
        area.floor === "down" ? { ...area, floor: null } : area,
      );
      return home;
    }

    const moving = home.areas
      .filter((area) => area.floor === "down")
      .map((area) => area.id);
    home.floors = home.floors.map((floor) => ({
      ...floor,
      areas:
        floor.id === "down"
          ? []
          : floor.id === "up"
            ? [...floor.areas, ...moving]
            : floor.areas,
    }));
    home.areas = home.areas.map((area) =>
      area.floor === "down" ? { ...area, floor: "up" } : area,
    );
    return home;
  };

  it.each([
    ["its last area leaves", "empty", "[data-xray-floor-empty] h2"],
    ["it is removed", "gone", "[data-xray-missing] h2"],
  ] as const)(
    "moves to the title of what is left when %s while its list has it",
    async (_what, how, title) => {
      const fake = house();
      const { wrapper } = await mountPanel(
        fake.hass,
        "/xray/floor/down?view=list&lens=energy",
      );
      await flushPromises();
      const room = wrapper.find("[data-xray-energy-list] a");
      (room.element as HTMLElement).focus();
      expect(document.activeElement).toBe(room.element);

      fake.state.xray = changed(how);
      fake.tickXray({ changed: ["areas", "floors"], areas: [] });
      await flushPromises();

      expect(wrapper.find(title).exists()).toBe(true);
      expect(document.activeElement).toBe(wrapper.find(title).element);
    },
  );
});

describe("a twin on Energy", () => {
  it("draws what uses the most with the icon of the twin that says what it is", () => {
    // The washer says nothing of what it is; its twin is a power sensor.
    const twinned = (): XrayOverview => {
      const plain = overview();
      return {
        ...plain,
        devices: [
          ...plain.devices,
          {
            ...device("meter"),
            twin_of: "washer",
            domain: "sensor",
            device_class: "power",
          },
        ],
      };
    };
    const reading = readEnergyHome(
      readHome(twinned()),
      twinned(),
      ENERGY,
      "now",
      STATES,
    );

    expect(reading.most[0]).toMatchObject({
      id: "washer",
      name: "Washer",
      icon: "i-mdi-meter-electric-outline",
    });
  });
});
