/** The Energy lens of X-ray, on the page of the whole home. */
import type { HassEntity, HomeAssistant } from "@spook/shared/hass";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TODAY_EVERY } from "../src/composables/xray-energy";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";
import {
  expectCompactLegend,
  expectKeysFromTheFrame,
  expectPanEndsOverTheFrame,
  expectReadableWholeHome,
} from "./xray-frame-checks";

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
  name: id,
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

const power = (entityId: string, state: string, unit = "W"): HassEntity => ({
  entity_id: entityId,
  state,
  attributes: { unit_of_measurement: unit, device_class: "power" },
  last_changed: "2026-12-05T13:20:00Z",
  last_updated: "2026-12-05T13:20:00Z",
});

const meter = (
  name: string,
  area: string,
  overrides: Partial<XrayEnergy["meters"][number]> = {},
): XrayEnergy["meters"][number] => ({
  energy: `sensor.${name}_energy`,
  power: `sensor.${name}_power`,
  name: null,
  included_in: null,
  energy_only: false,
  minus_now: [],
  device: name,
  area,
  ...overrides,
});

const sensor = (
  entityId: string,
  area: string | null,
  device: string,
  overrides: Partial<XrayEnergy["sensors"][number]> = {},
): XrayEnergy["sensors"][number] => ({
  entity_id: entityId,
  kind: "power",
  device,
  area,
  counted: true,
  source: false,
  statistics: true,
  ...overrides,
});

/**
 * A small home. The kitchen group in the cupboard measures the dishwasher
 * in the kitchen; the oven in the kitchen and the washing machine in the
 * laundry measure on their own. A plug in the bathroom is not on the
 * energy dashboard. Nothing measures in the hallway.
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
      device: "grid",
      area: "cupboard",
    },
  ],
  meters: [
    meter("group", "cupboard", { minus_now: ["sensor.dishwasher_power"] }),
    meter("dishwasher", "kitchen", { included_in: "sensor.group_energy" }),
    meter("oven", "kitchen"),
    meter("washer", "laundry"),
  ],
  sensors: [
    sensor("sensor.grid_power", "cupboard", "grid", {
      counted: false,
      source: true,
    }),
    sensor("sensor.group_power", "cupboard", "group"),
    sensor("sensor.dishwasher_power", "kitchen", "dishwasher"),
    sensor("sensor.oven_power", "kitchen", "oven"),
    sensor("sensor.washer_power", "laundry", "washer"),
    sensor("sensor.plug_power", "bathroom", "plug", { counted: false }),
  ],
  devices: {
    group: { its_power: ["sensor.group_power"], energy: [] },
    dishwasher: { its_power: ["sensor.dishwasher_power"], energy: [] },
    oven: { its_power: ["sensor.oven_power"], energy: [] },
    washer: { its_power: ["sensor.washer_power"], energy: [] },
    plug: { its_power: ["sensor.plug_power"], energy: [] },
  },
};

const STATES: Record<string, HassEntity> = Object.fromEntries(
  [
    power("sensor.grid_power", "1500"),
    power("sensor.group_power", "500"),
    power("sensor.dishwasher_power", "300"),
    power("sensor.oven_power", "100"),
    power("sensor.washer_power", "0.6", "kW"),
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
  placed: 6,
  placed_at_least: false,
  not_placed: 4,
  over: false,
  meters: {},
  areas: [
    { area: "cupboard", value: 1, at_least: false, parts_over: false },
    { area: "kitchen", value: 3, at_least: false, parts_over: false },
    { area: "laundry", value: 2, at_least: false, parts_over: false },
  ],
  devices: { washer: { kwh: 2, at_least: false } },
  sensors: {},
  always_on_kwh: null,
};

const home = (energy: XrayEnergy = ENERGY) => {
  const fake = homeAssistant();
  const areas = [
    ["cupboard", "Meter cupboard", ["grid", "group"]],
    ["kitchen", "Kitchen", ["dishwasher", "oven", "fridge"]],
    ["laundry", "Laundry", ["washer"]],
    ["bathroom", "Bathroom", ["plug"]],
    ["hallway", "Hallway", ["lamp"]],
  ] as const;
  fake.state.xray = xrayOverview({
    floors: [],
    areas: areas.map(([id, name, devices]) => ({
      id,
      name,
      floor: null,
      icon: null,
      outside: false,
      outside_from: null,
      devices: [...devices],
    })),
    devices: areas
      .flatMap(([, , devices]) => devices)
      .map((id) => ({
        ...device(id),
        name: id[0]!.toUpperCase() + id.slice(1),
      })),
    counts: {
      floors: 0,
      areas: areas.length,
      devices: 10,
      things: 10,
      entities: 10,
      hubs: 0,
      no_room: 0,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });
  fake.state.xrayEnergy = structuredClone(energy);
  fake.state.xrayEnergyToday = structuredClone(TODAY);
  fake.hass.states = { ...STATES };
  return fake;
};

const asks = (
  callWS: ReturnType<typeof homeAssistant>["callWS"],
  type: string,
) => callWS.mock.calls.filter(([message]) => message.type === type).length;

const tile = (
  wrapper: Awaited<ReturnType<typeof mountPanel>>["wrapper"],
  area: string,
) => wrapper.find(`[data-xray-energy-room=${area}]`);

/** Home Assistant hands the panel a new `hass`, with these states changed. */
const changeStates = (
  hassRef: { value: HomeAssistant },
  states: Record<string, HassEntity>,
) => {
  hassRef.value = {
    ...hassRef.value,
    states: { ...hassRef.value.states, ...states },
  };
};

describe("the Energy lens", () => {
  it("is offered in the switch, after Connections", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, "/xray?view=picture");

    const lenses = wrapper.findAll("[data-xray-lens]");
    expect(lenses.map((lens) => lens.attributes("data-xray-lens"))).toEqual([
      "rooms",
      "who_uses",
      "problems",
      "connections",
      "energy",
    ]);
    expect(lenses[4]!.attributes("href")).toContain("lens=energy");
  });

  it("draws its own icon from the bundle, not a Material Design one", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, "/xray?view=picture");

    expect(
      wrapper
        .find("[data-xray-lens=energy] [data-spook-icon]")
        .attributes("data-spook-icon"),
    ).toBe("energy-monitor");
  });

  it("asks what measures only in its lens: Rooms pays nothing", async () => {
    const { hass, callWS, tickXray } = home();
    await mountPanel(hass, "/xray?view=picture");

    tickXray({ changed: ["energy"], areas: [] });
    await flushPromises();

    expect(asks(callWS, "spook/xray/energy")).toBe(0);
    expect(asks(callWS, "spook/xray/energy_today")).toBe(0);
  });

  it("asks again on a tick of energy, and not on one of links", async () => {
    const { hass, callWS, tickXray } = home();
    await mountPanel(hass, "/xray?view=picture&lens=energy");
    expect(asks(callWS, "spook/xray/energy")).toBe(1);

    tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/energy")).toBe(1);

    tickXray({ changed: ["energy"], areas: ["kitchen"] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/energy")).toBe(2);
  });
});

describe("the legend of the whole home", () => {
  it("keeps small on a phone, with every word: none of it only explains", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    // "Measures and not" and "At least: a meter is not reachable" say
    // what a mark is only whole: nothing goes on a phone.
    const legend = wrapper.find('ul[aria-label*="energy.legend.label"]');
    expectCompactLegend(legend);
    expect(legend.findAll("[data-xray-legend-text]")).toHaveLength(0);
    expect(legend.text()).toContain("xray.energy.legend.measures_text");
  });
});

describe("the picture of the whole home", () => {
  it("opens readable, with the legend and the zoom under the house, and no crumb", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    expectReadableWholeHome(wrapper, "[data-xray-energy-frame]");
    await expectKeysFromTheFrame(wrapper, "[data-xray-energy-frame]");
    await expectPanEndsOverTheFrame(wrapper, "[data-xray-energy-frame]");
  });

  it("puts Now and Today with the bar, over the house, never on a room", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    const over = wrapper.find("[data-xray-over]");
    expect(over.find("[data-xray-bar]").exists()).toBe(true);
    expect(over.find('a[href*="energy=today"]').exists()).toBe(true);
  });

  it("keeps every room where it is when the numbers are read again", async () => {
    const { hass } = home();
    const { wrapper, hassRef } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );
    const places = () =>
      wrapper
        .findAll("[data-xray-energy-room]")
        .map((room) => room.attributes("style"));
    const world = () =>
      (wrapper.find("[data-xray-world]").element as HTMLElement).style.cssText;
    const before = { places: places(), world: world() };

    // From 400 W to 10.30 kW in the kitchen: a longer number, a new share.
    changeStates(hassRef, {
      "sensor.oven_power": power("sensor.oven_power", "10000"),
    });
    vi.advanceTimersByTime(5_000);
    await flushPromises();

    expect(
      tile(wrapper, "kitchen").find("[data-xray-energy-value]").text(),
    ).toBe("10.30kW");
    expect(places()).toEqual(before.places);
    expect(world()).toBe(before.world);
  });
});

describe("Now", () => {
  it("places what each room uses, a part in its own room", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    // The group's 500 W minus the dishwasher's 300 W.
    expect(
      tile(wrapper, "cupboard").find("[data-xray-energy-value]").text(),
    ).toBe("200W");
    expect(
      tile(wrapper, "kitchen").find("[data-xray-energy-value]").text(),
    ).toBe("400W");
    // 0.6 kW, in W.
    expect(
      tile(wrapper, "laundry").find("[data-xray-energy-value]").text(),
    ).toBe("600W");
    expect(tile(wrapper, "laundry").text()).toContain(
      '<component.spook.config_panel.xray.energy.tile.share_now {"share":40}>',
    );
  });

  it("says what the meters place of the home: I can place", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    const side = wrapper.find("[data-xray-energy-side]");
    expect(side.find("[data-xray-energy-home]").text()).toContain("1.50kW");
    expect(side.find("[data-xray-energy-placed]").text()).toBe(
      '<component.spook.config_panel.xray.energy.side.place {"value":"1.20 kW"}>',
    );
  });

  it("says at least for a room with a meter that is not reachable", async () => {
    const { hass } = home();
    hass.states["sensor.dishwasher_power"] = power(
      "sensor.dishwasher_power",
      "unavailable",
    );
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    const kitchen = tile(wrapper, "kitchen");
    expect(kitchen.find("[data-xray-energy-value]").text()).toBe(
      "<component.spook.config_panel.xray.energy.at_least> 100W",
    );
    expect(kitchen.find("[data-xray-energy-foot]").text()).toBe(
      "<component.spook.config_panel.xray.energy.tile.missing_now_one>",
    );
    // Which one: the square of the dishwasher is the orange one.
    expect(kitchen.findAll(".xray-square[data-missing]")).toHaveLength(1);
    expect(kitchen.attributes("aria-label")).toContain(
      '<component.spook.config_panel.xray.energy.tile.label_at_least {"value":"100 W"}>',
    );
    // What the home uses does not change: the group still measures.
    expect(wrapper.find("[data-xray-energy-placed]").text()).toBe(
      '<component.spook.config_panel.xray.energy.side.place {"value":"1.20 kW"}>',
    );
  });

  it("says I can place at least, when a meter at the top has no number", async () => {
    const { hass } = home();
    hass.states["sensor.washer_power"] = power(
      "sensor.washer_power",
      "unknown",
    );
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    expect(wrapper.find("[data-xray-energy-placed]").text()).toBe(
      '<component.spook.config_panel.xray.energy.side.place_at_least {"value":"600 W"}>',
    );
  });

  it("works the numbers out again every five seconds, not on every change", async () => {
    const { hass } = home();
    const { wrapper, hassRef } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    changeStates(hassRef, {
      "sensor.oven_power": power("sensor.oven_power", "1100"),
    });
    await flushPromises();
    expect(
      tile(wrapper, "kitchen").find("[data-xray-energy-value]").text(),
    ).toBe("400W");

    vi.advanceTimersByTime(5_000);
    await flushPromises();
    expect(
      tile(wrapper, "kitchen").find("[data-xray-energy-value]").text(),
    ).toBe("1.40kW");
  });

  it("shows sensors nothing adds up, and a room where nothing measures", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    const bathroom = tile(wrapper, "bathroom");
    expect(bathroom.find("[data-xray-energy-value]").exists()).toBe(false);
    expect(bathroom.find("[data-xray-energy-sensors]").text()).toBe(
      '<component.spook.config_panel.xray.energy.tile.sensors_now {"count":1}>',
    );
    expect(bathroom.find("[data-xray-energy-foot]").text()).toBe(
      "<component.spook.config_panel.xray.energy.tile.not_counted>",
    );

    const hallway = tile(wrapper, "hallway");
    expect(hallway.attributes("data-nothing")).toBeDefined();
    expect(hallway.find("[data-xray-energy-foot]").text()).toBe(
      "<component.spook.config_panel.xray.energy.tile.nothing>",
    );
  });

  it("never says a room with a source helper in it is not on the energy dashboard", async () => {
    // Solar panels by a helper on no device, placed in the bathroom by its
    // area: the settings name something there.
    const energy = structuredClone(ENERGY);
    energy.sources.push({
      type: "solar",
      name: null,
      power: "sensor.solar_power",
      power_flows: {},
      energy: { solar: "sensor.solar_energy" },
      device: null,
      area: "bathroom",
    });
    const { hass } = home(energy);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    expect(
      tile(wrapper, "bathroom").find("[data-xray-energy-foot]").text(),
    ).toBe("<component.spook.config_panel.xray.energy.tile.not_added_up>");
  });

  it("never says a room with a source's other sensor in it is not on the energy dashboard", async () => {
    // The grid is placed in the cupboard by its power; its import sensor
    // sits on the bathroom's plug, so the settings name something there.
    const energy = structuredClone(ENERGY);
    energy.sensors.push(
      sensor("sensor.grid_import", "bathroom", "plug", {
        kind: "energy",
        counted: false,
        source: true,
      }),
    );
    for (const when of ["", "&energy=today"]) {
      const { hass } = home(energy);
      const { wrapper } = await mountPanel(
        hass,
        `/xray?view=picture&lens=energy${when}`,
      );
      expect(
        tile(wrapper, "bathroom").find("[data-xray-energy-foot]").text(),
      ).not.toBe("<component.spook.config_panel.xray.energy.tile.not_counted>");
      wrapper.unmount();
    }
  });

  it("explains at least in the legend only when a room says it", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );
    expect(wrapper.find("[data-xray-energy-legend-at-least]").exists()).toBe(
      false,
    );

    const missing = home();
    missing.hass.states["sensor.dishwasher_power"] = power(
      "sensor.dishwasher_power",
      "unavailable",
    );
    const { wrapper: withMissing } = await mountPanel(
      missing.hass,
      "/xray?view=picture&lens=energy",
    );
    expect(
      withMissing.find("[data-xray-energy-legend-at-least]").text(),
    ).toContain(
      "<component.spook.config_panel.xray.energy.legend.at_least_now>",
    );
  });

  it("never asks the recorder", async () => {
    const { hass, callWS } = home();
    await mountPanel(hass, "/xray?view=picture&lens=energy");

    vi.advanceTimersByTime(TODAY_EVERY);
    await flushPromises();

    expect(asks(callWS, "spook/xray/energy_today")).toBe(0);
  });
});

describe("Today", () => {
  it("is in the address, and keeps the lens and the view", async () => {
    const { hass } = home();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    await wrapper.find("[data-xray-energy-when=today]").trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.query).toEqual({
      view: "picture",
      lens: "energy",
      energy: "today",
    });
    expect(
      wrapper.find("[data-xray-energy-when=today]").attributes("aria-current"),
    ).toBe("page");
  });

  it("shows what each room used, from the statistics", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy&energy=today",
    );

    expect(
      tile(wrapper, "kitchen").find("[data-xray-energy-value]").text(),
    ).toBe("3.0kWh");
    expect(tile(wrapper, "kitchen").text()).toContain(
      '<component.spook.config_panel.xray.energy.tile.share_today {"share":30}>',
    );
    expect(wrapper.find("[data-xray-energy-placed]").text()).toBe(
      '<component.spook.config_panel.xray.energy.side.place {"value":"6.0 kWh"}>',
    );
  });

  /** Every meter with statistics today: no room says at least. */
  const allKnown = (fake: ReturnType<typeof home>) => {
    fake.state.xrayEnergyToday.meters = Object.fromEntries(
      ENERGY.meters.map((each) => [
        each.energy,
        { kwh: 1, rest: null, parts_over: false },
      ]),
    );
    return fake;
  };

  it("says a room that only measures power is not on the energy dashboard", async () => {
    // The bathroom's plug measures power, which nothing counts: Today it
    // has nothing to add up, and says why, like Now.
    const { hass } = allKnown(home());
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy&energy=today",
    );

    const bathroom = tile(wrapper, "bathroom");
    expect(bathroom.find("[data-xray-energy-value]").exists()).toBe(false);
    expect(bathroom.find("[data-xray-energy-foot]").text()).toBe(
      "<component.spook.config_panel.xray.energy.tile.not_counted>",
    );
    // A room with a meter of the settings says how many measure.
    expect(
      tile(wrapper, "laundry").find("[data-xray-energy-foot]").text(),
    ).toBe(
      '<component.spook.config_panel.xray.energy.tile.measured {"measured":1,"devices":1}>',
    );
  });

  it("explains at least in the legend only when a room says it", async () => {
    const { hass } = allKnown(home());
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy&energy=today",
    );
    expect(wrapper.find("[data-xray-energy-legend-at-least]").exists()).toBe(
      false,
    );

    const missing = allKnown(home());
    missing.state.xrayEnergyToday.meters["sensor.oven_energy"]!.kwh = null;
    missing.state.xrayEnergyToday.areas[1]!.at_least = true;
    const { wrapper: withMissing } = await mountPanel(
      missing.hass,
      "/xray?view=picture&lens=energy&energy=today",
    );
    expect(
      withMissing.find("[data-xray-energy-legend-at-least]").text(),
    ).toContain(
      "<component.spook.config_panel.xray.energy.legend.at_least_today>",
    );
  });

  it("names only what the energy settings count as using the most", async () => {
    // A pellet stove whose power sensor is its heat, a phase of the grid
    // meter, and a counted homelab plug: only the plug uses anything.
    const energy = structuredClone(ENERGY);
    energy.meters = [meter("homelab", "laundry")];
    energy.sensors = [
      sensor("sensor.grid_power", "cupboard", "grid", {
        counted: false,
        source: true,
      }),
      sensor("sensor.grid_phase_power", "cupboard", "grid", {
        counted: false,
      }),
      sensor("sensor.fridge_heat", "kitchen", "fridge", { counted: false }),
      sensor("sensor.homelab_power", "laundry", "homelab"),
    ];
    energy.devices = {
      grid: {
        its_power: ["sensor.grid_power", "sensor.grid_phase_power"],
        energy: [],
      },
      fridge: { its_power: ["sensor.fridge_heat"], energy: [] },
      homelab: { its_power: ["sensor.homelab_power"], energy: [] },
    };
    const fake = home(energy);
    fake.hass.states["sensor.grid_power"] = power("sensor.grid_power", "789");
    fake.hass.states["sensor.grid_phase_power"] = power(
      "sensor.grid_phase_power",
      "789",
    );
    fake.hass.states["sensor.fridge_heat"] = power(
      "sensor.fridge_heat",
      "2.4",
      "kW",
    );
    fake.hass.states["sensor.homelab_power"] = power(
      "sensor.homelab_power",
      "166",
    );
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=energy",
    );

    const most = wrapper.findAll("[data-xray-energy-most]");
    expect(most).toHaveLength(1);
    expect(most[0]!.text()).toContain("166 W");
  });

  it("names a channel of a meter by the name the settings give it", async () => {
    const energy = structuredClone(ENERGY);
    energy.meters = [
      meter("grid", "cupboard", {
        energy: "sensor.heat_pump_energy",
        power: "sensor.heat_pump_power",
        name: "Heat pump",
      }),
    ];
    energy.sensors = [
      sensor("sensor.grid_power", "cupboard", "grid", {
        counted: false,
        source: true,
      }),
      sensor("sensor.heat_pump_power", "cupboard", "grid"),
    ];
    energy.devices = {
      grid: { its_power: ["sensor.heat_pump_power"], energy: [] },
    };
    const fake = home(energy);
    fake.hass.states["sensor.heat_pump_power"] = power(
      "sensor.heat_pump_power",
      "1200",
    );
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=energy",
    );

    const most = wrapper.findAll("[data-xray-energy-most]");
    expect(most).toHaveLength(1);
    expect(most[0]!.text()).toContain("Heat pump");
  });

  it("says at least for a device that used the most, when a meter has no statistics", async () => {
    const fake = home();
    fake.state.xrayEnergyToday = {
      ...structuredClone(TODAY),
      devices: { washer: { kwh: 2, at_least: true } },
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=energy&energy=today",
    );

    expect(wrapper.find("[data-xray-energy-most]").text()).toContain(
      '<component.spook.config_panel.xray.energy.side.most_at_least {"value":"2.0 kWh"}>',
    );
  });

  it("keeps Today on the way to a device that used the most", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy&energy=today",
    );

    const link = wrapper.find("[data-xray-energy-most] a");
    expect(link.attributes("href")).toContain("energy=today");
  });

  it("asks the recorder again every five minutes, and stops once it goes", async () => {
    const { hass, callWS } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy&energy=today",
    );
    expect(asks(callWS, "spook/xray/energy_today")).toBe(1);

    vi.advanceTimersByTime(TODAY_EVERY);
    await flushPromises();
    expect(asks(callWS, "spook/xray/energy_today")).toBe(2);

    await wrapper.find("[data-xray-energy-when=now]").trigger("click");
    await flushPromises();
    vi.advanceTimersByTime(TODAY_EVERY);
    await flushPromises();
    expect(asks(callWS, "spook/xray/energy_today")).toBe(2);
  });

  it("says so when the recorder cannot answer", async () => {
    const fake = home();
    fake.state.xrayEnergyToday = { ...TODAY, statistics: false };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=energy&energy=today",
    );

    expect(wrapper.find("[data-xray-energy-no-statistics]").text()).toContain(
      "<component.spook.config_panel.xray.energy.no_statistics.title>",
    );
  });
});

describe("without energy settings", () => {
  const NOT_SET_UP: XrayEnergy = {
    ...ENERGY,
    set_up: false,
    sources: [],
    meters: [],
    sensors: ENERGY.sensors
      .filter((each) => !each.source)
      .map((each) => ({ ...each, counted: false })),
  };

  it("adds nothing up, and opens the energy settings in Home Assistant", async () => {
    const { hass } = home(NOT_SET_UP);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    expect(wrapper.find("[data-xray-energy-home]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-energy-value]").exists()).toBe(false);
    expect(
      tile(wrapper, "kitchen").find("[data-xray-energy-foot]").text(),
    ).toBe("<component.spook.config_panel.xray.energy.tile.not_added_up>");

    const button = wrapper.find("[data-xray-energy-set-up]");
    expect(button.attributes("href")).toBe("/config/energy");
    expect(button.text()).toBe(
      "<component.spook.config_panel.xray.energy.side.set_up>",
    );
  });

  it("never asks the recorder for Today", async () => {
    const { hass, callWS } = home(NOT_SET_UP);
    await mountPanel(hass, "/xray?view=picture&lens=energy&energy=today");

    expect(asks(callWS, "spook/xray/energy_today")).toBe(0);
  });
});

describe("without energy settings", () => {
  const unset = (): XrayEnergy => ({
    set_up: false,
    sources: [],
    meters: [],
    sensors: [
      sensor("sensor.plug_power", "bathroom", "plug", { counted: false }),
      sensor("sensor.plug_twin_power", "bathroom", "plug_twin", {
        counted: false,
      }),
      sensor("sensor.plug_energy", "bathroom", "plug", {
        counted: false,
        kind: "energy",
      }),
      sensor("sensor.plug_twin_energy", "bathroom", "plug_twin", {
        counted: false,
        kind: "energy",
      }),
      sensor("sensor.oven_energy", "kitchen", "oven", {
        counted: false,
        kind: "energy",
      }),
    ],
    devices: {
      plug: { its_power: ["sensor.plug_power"], energy: [] },
      plug_twin: { its_power: ["sensor.plug_twin_power"], energy: [] },
    },
  });

  it("names nothing as using the most: nothing says what is used", async () => {
    const fake = home(unset());
    fake.hass.states["sensor.plug_power"] = power("sensor.plug_power", "100");
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=energy",
    );

    expect(wrapper.findAll("[data-xray-energy-most]")).toHaveLength(0);
    expect(wrapper.text()).not.toContain("say_most_now");
  });

  it("counts energy sensors for Today, not power sensors", async () => {
    const { hass } = home(unset());
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy&energy=today",
    );

    expect(wrapper.find("[data-xray-energy-not-counted]").text()).toContain(
      '<component.spook.config_panel.xray.energy.side.not_counted_today {"count":3,"rooms":2}>',
    );
  });
});

describe("a home without areas", () => {
  it("still shows what the home uses", async () => {
    const fake = home();
    fake.state.xray = xrayOverview({
      floors: [],
      areas: [],
      devices: [],
      counts: {
        floors: 0,
        areas: 0,
        devices: 0,
        things: 0,
        entities: 0,
        hubs: 0,
        no_room: 0,
        services: 0,
        unavailable: 0,
        disabled: 0,
      },
    });
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=energy",
    );

    expect(wrapper.find("[data-xray-empty]").exists()).toBe(false);
    expect(
      wrapper.find("[data-xray-energy-side] [data-xray-energy-home]").text(),
    ).toContain("1.50kW");
  });
});

describe("a battery measured per direction", () => {
  it("reads its directions, not Home Assistant's net sensor", async () => {
    const energy = structuredClone(ENERGY);
    energy.sources.push({
      type: "battery",
      name: null,
      power: "sensor.battery_net",
      power_flows: {
        battery_to_home: "sensor.battery_out",
        grid_to_battery: "sensor.battery_in",
      },
      energy: {},
      device: null,
      area: null,
    });
    const fake = home(energy);
    fake.hass.states["sensor.battery_out"] = power("sensor.battery_out", "250");
    fake.hass.states["sensor.battery_net"] = power(
      "sensor.battery_net",
      "unavailable",
    );
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=energy",
    );

    expect(wrapper.find("[data-xray-energy-source=battery]").text()).toContain(
      "250 W",
    );
  });
});

describe("the list", () => {
  it("has the rooms biggest first, and where nothing measures in one row", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, "/xray?view=list&lens=energy");

    expect(
      wrapper
        .findAll("[data-xray-energy-row]")
        .map((row) => row.attributes("data-xray-energy-row")),
    ).toEqual(["laundry", "kitchen", "cupboard", "bathroom"]);
    expect(wrapper.find("[data-xray-energy-nothing]").text()).toBe("Hallway");
  });

  it("says in the row of a room measuring power only that it is not on the energy dashboard, Today too", async () => {
    for (const when of ["", "&energy=today"]) {
      const { hass } = home();
      const { wrapper } = await mountPanel(
        hass,
        `/xray?view=list&lens=energy${when}`,
      );
      expect(
        wrapper
          .find("[data-xray-energy-row=bathroom] .xray-energy-foot")
          .text(),
      ).toBe("<component.spook.config_panel.xray.energy.tile.not_counted>");
      wrapper.unmount();
    }
  });

  it("says at least in the row of a room with a meter that is not reachable", async () => {
    const { hass } = home();
    hass.states["sensor.oven_power"] = power(
      "sensor.oven_power",
      "unavailable",
    );
    const { wrapper } = await mountPanel(hass, "/xray?view=list&lens=energy");

    expect(
      wrapper
        .find("[data-xray-energy-row=kitchen] [data-xray-energy-value]")
        .text(),
    ).toBe("<component.spook.config_panel.xray.energy.at_least> 300W");
    expect(
      wrapper.find("[data-xray-energy-row=kitchen] .xray-energy-foot").text(),
    ).toContain(
      "<component.spook.config_panel.xray.energy.tile.measured_missing_now",
    );
  });

  it("lists meters in no room as No room yet, and says them beside the picture", async () => {
    const energy = structuredClone(ENERGY);
    energy.meters.push(
      meter("template", "", {
        area: null,
        device: null,
        power: "sensor.template_power",
      }),
    );
    energy.sensors.push(
      sensor("sensor.template_power", null, "", { device: null }),
    );
    const fake = home(energy);
    fake.hass.states["sensor.template_power"] = power(
      "sensor.template_power",
      "70",
    );

    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=list&lens=energy",
    );
    const row = wrapper.find('[data-xray-energy-row=""]');
    expect(row.text()).toContain(
      "<component.spook.config_panel.xray.corner.title>",
    );
    expect(row.find("a").attributes("href")).toContain("/xray/no-room");
    expect(row.find("[data-xray-energy-value]").text()).toBe("70W");

    // No device in no room, so no corner: the side says their number.
    const other = home(energy);
    other.hass.states["sensor.template_power"] = power(
      "sensor.template_power",
      "70",
    );
    const picture = await mountPanel(
      other.hass,
      "/xray?view=picture&lens=energy",
    );
    expect(picture.wrapper.find("[data-xray-corner]").exists()).toBe(false);
    expect(picture.wrapper.find("[data-xray-energy-no-room]").text()).toBe(
      '<component.spook.config_panel.xray.energy.side.no_room {"value":"70 W"}>',
    );
  });

  it("puts the number on a card above the rooms, and the rest under them", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, "/xray?view=list&lens=energy");

    const html = wrapper.html();
    const card = html.indexOf("data-xray-energy-compact");
    const rooms = html.indexOf("data-xray-energy-list");
    const ghost = html.indexOf("data-xray-energy-say");
    expect(card).toBeGreaterThan(-1);
    expect(card).toBeLessThan(rooms);
    expect(rooms).toBeLessThan(ghost);
    expect(
      wrapper
        .find("[data-xray-energy-compact] [data-xray-energy-placed]")
        .text(),
    ).toBe(
      '<component.spook.config_panel.xray.energy.side.place {"value":"1.20 kW"}>',
    );
    expect(
      wrapper
        .find("[data-xray-energy-compact] [data-xray-energy-when]")
        .exists(),
    ).toBe(true);
  });
});
