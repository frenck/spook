/** One room of X-ray through the Energy lens, on its own page. */
import type { HassEntity } from "@spook/shared/hass";
import type {
  XrayArea,
  XrayAreaDevice,
} from "@spook/shared/websocket/xray-area";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { icons } from "@iconify-json/mdi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { areaAnswer, areaDevice } from "./xray-area-fixtures";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});
enableAutoUnmount(afterEach);

const overviewDevice = (id: string, name: string): XrayDevice => ({
  id,
  name,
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
 * The kitchen group in the meter cupboard measures the dishwasher in the
 * kitchen. The oven measures on its own, the coffee plug is on no energy
 * dashboard, and the fridge measures nothing.
 */
const ENERGY: XrayEnergy = {
  set_up: true,
  sources: [],
  meters: [
    meter("group", "cupboard", { minus_now: ["sensor.dishwasher_power"] }),
    meter("dishwasher", "kitchen", { included_in: "sensor.group_energy" }),
    meter("oven", "kitchen"),
  ],
  sensors: [
    sensor("group", "cupboard"),
    sensor("dishwasher", "kitchen"),
    sensor("oven", "kitchen"),
    sensor("plug", "kitchen", { counted: false }),
  ],
  devices: {
    group: { its_power: ["sensor.group_power"], energy: [] },
    dishwasher: { its_power: ["sensor.dishwasher_power"], energy: [] },
    oven: { its_power: ["sensor.oven_power"], energy: [] },
    plug: { its_power: ["sensor.plug_power"], energy: [] },
  },
};

const STATES: Record<string, HassEntity> = Object.fromEntries(
  [
    power("sensor.group_power", "500"),
    power("sensor.dishwasher_power", "300"),
    power("sensor.oven_power", "100"),
    power("sensor.plug_power", "7"),
  ].map((state) => [state.entity_id, state]),
);

const TODAY: XrayEnergyToday = {
  set_up: true,
  statistics: true,
  since: "2026-12-05T00:00:00+01:00",
  until: "2026-12-05T13:15:00+01:00",
  home: 10,
  home_missing: [],
  placed: 4,
  placed_at_least: false,
  not_placed: 6,
  over: false,
  meters: {
    "sensor.group_energy": { kwh: 2, at_least: false },
    "sensor.dishwasher_energy": { kwh: 0.5, at_least: false },
    "sensor.oven_energy": { kwh: 1.2, at_least: false },
  } as unknown as XrayEnergyToday["meters"],
  areas: [
    { area: "cupboard", value: 1.5, at_least: false, parts_over: false },
    { area: "kitchen", value: 1.7, at_least: false, parts_over: false },
  ],
  devices: {
    group: { kwh: 2, at_least: false },
    dishwasher: { kwh: 0.5, at_least: false },
    oven: { kwh: 1.2, at_least: false },
  },
  sensors: {},
  always_on_kwh: null,
};

const AREAS = [
  ["cupboard", "Meter cupboard", ["group"]],
  ["kitchen", "Kitchen", ["dishwasher", "oven", "plug", "fridge"]],
  ["hallway", "Hallway", ["lamp"]],
] as const;

const NAMES: Record<string, string> = {
  group: "Kitchen group",
  dishwasher: "Dishwasher",
  oven: "Oven",
  plug: "Coffee machine plug",
  fridge: "Fridge",
  lamp: "Hallway lamp",
};

/** What a device of the answer is, by its ID, over the plain one. */
type Typed = Record<string, Partial<XrayAreaDevice>>;

const answerOf = (areaId: string, typed: Typed = {}): XrayArea => {
  const [, name, devices] = AREAS.find(([id]) => id === areaId)!;
  return areaAnswer({
    area: { id: areaId, name, floor: null, icon: null },
    devices: devices.map((id) =>
      areaDevice(id, { name: NAMES[id], ...typed[id] }),
    ),
  });
};

const home = (energy: XrayEnergy = ENERGY, typed: Typed = {}) => {
  const fake = homeAssistant();
  fake.state.xray = xrayOverview({
    floors: [],
    areas: AREAS.map(([id, name, devices]) => ({
      id,
      name,
      floor: null,
      icon: null,
      outside: false,
      outside_from: null,
      devices: [...devices],
    })),
    devices: Object.entries(NAMES).map(([id, name]) =>
      overviewDevice(id, name),
    ),
  });
  fake.state.xrayEnergy = structuredClone(energy);
  fake.state.xrayEnergyToday = structuredClone(TODAY);
  fake.hass.states = { ...STATES };

  const faked = fake.callWS.getMockImplementation()!;
  fake.callWS.mockImplementation((async (message: Record<string, unknown>) =>
    message.type === "spook/xray/area"
      ? structuredClone(answerOf(String(message.area_id), typed))
      : faked(message)) as typeof faked);
  return fake;
};

/** What the fake Home Assistant says for a string of the room. */
const said = (key: string, params?: Record<string, string>) =>
  `<component.spook.config_panel.xray.energy.room.${key}${params ? ` ${JSON.stringify(params)}` : ""}>`;

type Wrapper = Awaited<ReturnType<typeof mountPanel>>["wrapper"];

const picture = (wrapper: Wrapper) =>
  wrapper.find("[data-xray-energy-room-picture]");

const deviceOn = (wrapper: Wrapper, id: string) =>
  picture(wrapper).find(`[data-xray-energy-device=${id}]`);

describe("a room through the Energy lens", () => {
  it("opens with the lens in the address, and Rooms without it", async () => {
    const { hass } = home();
    const energy = await mountPanel(hass, "/xray/area/kitchen?lens=energy");
    expect(picture(energy.wrapper).exists()).toBe(true);
    energy.wrapper.unmount();

    const rooms = await mountPanel(home().hass, "/xray/area/kitchen");
    expect(picture(rooms.wrapper).exists()).toBe(false);
    expect(rooms.wrapper.find("[data-xray-room]").exists()).toBe(true);
  });

  it("offers only the lenses with a room page, and stays in the room", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/kitchen?lens=energy",
    );

    const lenses = picture(wrapper).findAll("[data-xray-lens]");
    expect(lenses.map((lens) => lens.attributes("data-xray-lens"))).toEqual([
      "rooms",
      "who_uses",
      "problems",
      "connections",
      "energy",
    ]);
    expect(lenses[0]!.attributes("href")).toBe("/xray/area/kitchen");
    expect(lenses[1]!.attributes("href")).toBe(
      "/xray/area/kitchen?lens=who_uses",
    );
    expect(lenses[2]!.attributes("href")).toBe(
      "/xray/area/kitchen?lens=problems",
    );
    expect(lenses[3]!.attributes("href")).toBe(
      "/xray/area/kitchen?lens=connections",
    );
    expect(lenses[4]!.attributes("aria-current")).toBe("page");
  });

  it("offers the same lenses inside a room under Rooms", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, "/xray/area/kitchen");

    const lenses = wrapper.findAll("[data-xray-lens]");
    expect(lenses.map((lens) => lens.attributes("data-xray-lens"))).toEqual([
      "rooms",
      "who_uses",
      "problems",
      "connections",
      "energy",
    ]);
    expect(lenses[4]!.attributes("href")).toBe(
      "/xray/area/kitchen?lens=energy",
    );
  });

  it("groups the devices by how they count, with their number", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/kitchen?lens=energy",
    );

    const groups = picture(wrapper)
      .findAll("[data-xray-group]")
      .map((group) => group.attributes("data-xray-group"));
    expect(groups).toEqual([
      "counted",
      "part_of:sensor.group_energy",
      "not_counted",
      "nothing",
    ]);
    expect(
      picture(wrapper).find("[data-xray-energy-part-of]").text(),
    ).toContain(
      said("groups.part_of", {
        meter: "Kitchen group",
        area: "Meter cupboard",
      }),
    );
    expect(
      picture(wrapper).find("[data-xray-energy-part-of]").attributes("href"),
    ).toBe("/xray/area/cupboard?lens=energy");

    expect(deviceOn(wrapper, "oven").text()).toContain("100 W");
    expect(deviceOn(wrapper, "dishwasher").text()).toContain("300 W");
    expect(deviceOn(wrapper, "plug").attributes("data-role")).toBe(
      "not_counted",
    );
    expect(deviceOn(wrapper, "fridge").attributes("data-role")).toBe("nothing");
    // The room's number: what its meters place, the dishwasher in it.
    expect(
      picture(wrapper).find("[data-xray-energy-room-value]").text(),
    ).toContain("400");
  });

  it("moves the groups down by what the header takes beyond one row", async () => {
    // Happy DOM lays nothing out: the header gets the height of two rows,
    // the number the height of one, and the observers fire when the test
    // says so.
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observers.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const HEAD = 80;
    const ROW = 30;
    // An own getter on HTMLElement, put back as it was after: Happy DOM
    // keeps its own on a prototype further up.
    const prototype = HTMLElement.prototype;
    const own = Object.getOwnPropertyDescriptor(prototype, "offsetHeight");
    Object.defineProperty(prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.matches("[data-xray-energy-room-head]")) {
          return HEAD;
        }
        return this.matches(".xray-energy-amount") ? ROW : 0;
      },
    });

    try {
      const { hass } = home();
      const { wrapper } = await mountPanel(
        hass,
        "/xray/area/kitchen?lens=energy",
      );
      const room = () =>
        Number.parseFloat(
          picture(wrapper)
            .find("[data-xray-room]")
            .attributes("style")!
            .match(/height: ([\d.]+)px/)![1]!,
        );
      const groups = () =>
        picture(wrapper).find("[data-xray-group]").element.parentElement!.style
          .transform;
      const before = room();
      expect(groups()).toBe("translateY(0px)");

      for (const observer of observers) {
        observer();
      }
      await flushPromises();

      // The number and the share went under the name: a second row.
      expect(groups()).toBe(`translateY(${HEAD - ROW}px)`);
      expect(room()).toBe(before + HEAD - ROW);
    } finally {
      if (own) {
        Object.defineProperty(prototype, "offsetHeight", own);
      } else {
        delete (prototype as unknown as Record<string, unknown>).offsetHeight;
      }
      vi.unstubAllGlobals();
    }
  });

  it("says what is counted once, from the room of the part", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/kitchen?lens=energy",
    );

    expect(wrapper.find("[data-xray-energy-once]").text()).toBe(
      [
        said("side.once_title"),
        said("side.once_inside_one", {
          parts: "Dishwasher",
          parent: "Kitchen group",
          area: "Meter cupboard",
        }),
      ].join(" "),
    );
  });

  it("says what is counted once, from the room of the meter", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/cupboard?lens=energy",
    );

    expect(wrapper.find("[data-xray-energy-once]").text()).toBe(
      [
        said("side.once_title"),
        said("side.once_holds_one", {
          meter: "Kitchen group",
          parts: "Dishwasher",
          areas: "Kitchen",
        }),
      ].join(" "),
    );
  });

  it("says the rest of a meter is not known when a part has no number", async () => {
    const { hass } = home();
    hass.states = {
      ...hass.states,
      "sensor.dishwasher_power": power(
        "sensor.dishwasher_power",
        "unavailable",
      ),
    };
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/cupboard?lens=energy",
    );

    expect(wrapper.find("[data-xray-energy-once]").text()).toContain(
      said("side.rest_unknown_now_one", {
        meter: "Kitchen group",
        parts: "Dishwasher",
        areas: "Kitchen",
      }),
    );
    // The ghost names the meter whose part has no number, not the device
    // that uses the most.
    expect(wrapper.find("[data-xray-energy-say]").text()).toContain(
      said("side.say_part_unknown_now", { meters: "Kitchen group" }),
    );
  });

  it("shows what was used today, only today", async () => {
    const { hass, callWS } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/kitchen?lens=energy&energy=today",
    );

    expect(deviceOn(wrapper, "oven").text()).toContain("1.2 kWh");
    expect(deviceOn(wrapper, "oven").text()).not.toContain("W ");
    expect(wrapper.find("[data-xray-energy-room-total]").text()).toContain(
      said("side.so_far"),
    );
    expect(
      callWS.mock.calls.some(
        ([message]) => message.type === "spook/xray/energy_today",
      ),
    ).toBe(true);
  });

  it("says in the side when a number is a reading the settings leave out", async () => {
    // The oven is counted for its energy only; its power sensor is not in
    // the settings.
    const energy = structuredClone(ENERGY);
    energy.meters = energy.meters.map((each) =>
      each.device === "oven" ? { ...each, power: null } : each,
    );
    energy.sensors = energy.sensors.map((each) =>
      each.device === "oven" ? { ...each, counted: false } : each,
    );
    const { hass } = home(energy);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/kitchen?lens=energy",
    );

    const oven = wrapper
      .findAll("[data-xray-energy-measured]")
      .find((row) => row.text().includes("Oven"))!;
    expect(oven.text()).toContain(said("tile.power_not_counted"));
  });

  it("says plainly when nothing in the room measures", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=energy",
    );

    expect(wrapper.find("[data-xray-energy-say]").text()).toBe(
      said("side.say_nothing_now"),
    );
    expect(deviceOn(wrapper, "lamp").attributes("data-role")).toBe("nothing");
  });
});

describe("a device that says what it senses, through the Energy lens", () => {
  // The oven measures power: drawn as a meter, the way Rooms draws it.
  const TYPED: Typed = {
    oven: { domain: "sensor", device_class: "power" },
  };
  const meter = /d="([^"]+)"/.exec(
    icons.icons["meter-electric-outline"]!.body,
  )![1];

  const drawn = async (path: string) => {
    const { hass } = home(ENERGY, TYPED);
    const { wrapper } = await mountPanel(hass, path);
    await vi.dynamicImportSettled();
    await flushPromises();
    return wrapper;
  };

  it("draws it by what it senses on the picture", async () => {
    const wrapper = await drawn("/xray/area/kitchen?lens=energy");

    expect(deviceOn(wrapper, "oven").find("svg path").attributes("d")).toBe(
      meter,
    );
  });

  it("draws it by what it senses in the rows", async () => {
    const wrapper = await drawn("/xray/area/kitchen?lens=energy");

    const row = wrapper
      .findAll("[data-xray-energy-room-rows] a")
      .find((link) => link.attributes("href")?.includes("oven"))!;
    expect(row.find("svg path").attributes("d")).toBe(meter);
  });

  it("draws it by what it senses beside the picture", async () => {
    const wrapper = await drawn("/xray/area/kitchen?lens=energy");

    const measured = wrapper
      .findAll("[data-xray-energy-room-side] [data-xray-energy-measured]")
      .find((row) => row.text().includes("Oven"))!;
    expect(measured.find("svg path").attributes("d")).toBe(meter);
  });
});
