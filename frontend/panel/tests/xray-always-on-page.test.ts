/** Always on, the third view of the Energy lens: the whole home and a room. */
import type {
  XrayArea,
  XrayAreaDevice,
} from "@spook/shared/websocket/xray-area";
import type {
  XrayAlwaysOn,
  XrayAlwaysOnAnswer,
  XrayAlwaysOnDevice,
} from "@spook/shared/websocket/xray-always-on";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { icons } from "@iconify-json/mdi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALWAYS_ON_EVERY } from "../src/composables/xray-energy";
import { areaAnswer, areaDevice } from "./xray-area-fixtures";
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

const NAMES: Record<string, string> = {
  media: "Media cabinet",
  plug: "Reading lamp plug",
  lamp: "Ceiling light",
  fridge: "Fridge",
  pump: "Pond pump",
  bell: "Doorbell",
};

const AREAS = [
  ["living", "Living room", ["media", "plug", "lamp"]],
  ["kitchen", "Kitchen", ["fridge"]],
  ["garden", "Garden", ["pump"]],
  ["hall", "Hall", ["bell"]],
] as const;

const device = (id: string): XrayDevice => ({
  id,
  name: NAMES[id]!,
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

const meter = (id: string, area: string): XrayEnergy["meters"][number] => ({
  energy: `sensor.${id}_energy`,
  power: `sensor.${id}_power`,
  name: null,
  included_in: null,
  energy_only: false,
  minus_now: [],
  device: id,
  area,
});

const ENERGY: XrayEnergy = {
  set_up: true,
  sources: [
    {
      type: "grid",
      name: null,
      power: null,
      power_flows: {},
      energy: { from_grid: "sensor.grid_import" },
      device: null,
      area: null,
    },
  ],
  meters: [
    meter("media", "living"),
    meter("plug", "living"),
    meter("fridge", "kitchen"),
    meter("pump", "garden"),
  ],
  sensors: [],
  devices: Object.fromEntries(
    ["media", "plug", "fridge", "pump"].map((id) => [
      id,
      { its_power: [`sensor.${id}_power`], energy: [`sensor.${id}_energy`] },
    ]),
  ),
};

const answer = (
  watts: number | null,
  overrides: Partial<XrayAlwaysOnAnswer> = {},
): XrayAlwaysOnAnswer => ({
  watts,
  kwh_a_day: watts === null ? null : Math.round(watts * 24) / 1000,
  lows: [],
  reason: null,
  from: null,
  ...overrides,
});

const alwaysOnDevice = (
  id: string,
  area: string,
  watts: number | null,
  overrides: Partial<XrayAlwaysOnDevice> = {},
): XrayAlwaysOnDevice => ({
  device: id,
  area,
  meant_on: false,
  ...answer(watts),
  ...overrides,
});

const ALWAYS_ON: XrayAlwaysOn = {
  set_up: true,
  statistics: true,
  days: [],
  home: answer(310),
  home_missing: [],
  placed: 182,
  not_placed: 128,
  part_missing: false,
  without_number: [],
  rooms: [
    { area: "living", part_missing: false, ...answer(43) },
    { area: "kitchen", part_missing: false, ...answer(25) },
    {
      area: "garden",
      part_missing: false,
      ...answer(null, { reason: "unsteady" }),
    },
  ],
  devices: [
    alwaysOnDevice("media", "living", 42),
    alwaysOnDevice("plug", "living", 1),
    alwaysOnDevice("pump", "garden", null, {
      reason: "unsteady",
      lows: [0, 61, 12, null, 30, 0, 44],
    }),
    alwaysOnDevice("fridge", "kitchen", 25, { meant_on: true }),
  ],
};

const TODAY: XrayEnergyToday = {
  set_up: true,
  statistics: true,
  since: "2026-12-05T00:00:00+01:00",
  until: "2026-12-05T13:15:00+01:00",
  home: 9.6,
  home_missing: [],
  placed: 6,
  placed_at_least: false,
  not_placed: 3.6,
  over: false,
  meters: {},
  areas: [],
  devices: {},
  sensors: {},
  always_on_kwh: 4.1,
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

const home = (always: XrayAlwaysOn = ALWAYS_ON, typed: Typed = {}) => {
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
    devices: Object.keys(NAMES).map(device),
  });
  fake.state.xrayEnergy = structuredClone(ENERGY);
  fake.state.xrayEnergyToday = structuredClone(TODAY);
  fake.state.xrayAlwaysOn = structuredClone(always);
  fake.hass.user = { id: "me", name: "Me", is_admin: true };

  const faked = fake.callWS.getMockImplementation()!;
  fake.callWS.mockImplementation((async (message: Record<string, unknown>) =>
    message.type === "spook/xray/area"
      ? structuredClone(answerOf(String(message.area_id), typed))
      : faked(message)) as typeof faked);
  return fake;
};

const asks = (
  callWS: ReturnType<typeof homeAssistant>["callWS"],
  type: string,
) => callWS.mock.calls.filter(([message]) => message.type === type).length;

/** What the fake Home Assistant says for a string of Always on. */
const said = (key: string, params?: Record<string, string | number>) =>
  `<component.spook.config_panel.xray.energy.always_on.${key}${params ? ` ${JSON.stringify(params)}` : ""}>`;

const HOME = "/xray?view=picture&lens=energy&energy=always_on";

type Wrapper = Awaited<ReturnType<typeof mountPanel>>["wrapper"];

const section = (wrapper: Wrapper, key: string) =>
  wrapper.find(
    `[data-xray-always-on-side] [data-xray-always-on-section=${key}]`,
  );

describe("the legend of the whole home", () => {
  it("keeps small on a phone, with the names of the marks", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, HOME);
    await flushPromises();

    const legend = wrapper.find(
      'ul[aria-label*="energy.always_on.legend.label"]',
    );
    expectCompactLegend(legend);
    expect(legend.findAll("[data-xray-legend-text]")).toHaveLength(1);
  });
});

describe("the picture of the whole home", () => {
  it("opens readable, with the legend and the zoom under the house, and no crumb", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, HOME);
    await flushPromises();

    expectReadableWholeHome(wrapper, "[data-xray-always-on-frame]");
    await expectKeysFromTheFrame(wrapper, "[data-xray-always-on-frame]");
    await expectPanEndsOverTheFrame(wrapper, "[data-xray-always-on-frame]");
  });
});

describe("the switch", () => {
  it("offers Always on after Now and Today, in the address", async () => {
    const { hass } = home();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy",
    );

    const items = wrapper.findAll("[data-xray-energy-when] a");
    expect(
      items.map((item) => item.attributes("data-xray-energy-when")),
    ).toEqual(["now", "today", "always_on"]);
    expect(
      wrapper
        .find("[data-xray-energy-when=always_on] [data-spook-icon]")
        .attributes("data-spook-icon"),
    ).toBe("power-sleep-off");

    await wrapper.find("[data-xray-energy-when=always_on]").trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.query).toEqual({
      view: "picture",
      lens: "energy",
      energy: "always_on",
    });
    expect(wrapper.find("[data-xray-always-on]").exists()).toBe(true);
  });
});

describe("asking", () => {
  it("never asks while Now or Today shows", async () => {
    const { hass, callWS, tickXray } = home();
    const now = await mountPanel(hass, "/xray?view=picture&lens=energy");
    tickXray({ changed: ["energy"], areas: [] });
    await flushPromises();
    now.wrapper.unmount();

    await mountPanel(hass, "/xray?view=picture&lens=energy&energy=today");
    tickXray({ changed: ["energy"], areas: [] });
    await flushPromises();

    expect(asks(callWS, "spook/xray/always_on")).toBe(0);
  });

  it("asks on a tick of energy, and every ten minutes for the new day", async () => {
    const { hass, callWS, tickXray } = home();
    const { wrapper } = await mountPanel(hass, HOME);
    expect(asks(callWS, "spook/xray/always_on")).toBe(1);

    vi.advanceTimersByTime(ALWAYS_ON_EVERY - 1);
    await flushPromises();
    expect(asks(callWS, "spook/xray/always_on")).toBe(1);

    vi.advanceTimersByTime(1);
    await flushPromises();
    expect(asks(callWS, "spook/xray/always_on")).toBe(2);

    tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/always_on")).toBe(2);

    tickXray({ changed: ["energy"], areas: [] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/always_on")).toBe(3);

    // Leaving Always on stops the timer with it.
    wrapper.unmount();
    vi.advanceTimersByTime(ALWAYS_ON_EVERY * 2);
    await flushPromises();
    expect(asks(callWS, "spook/xray/always_on")).toBe(3);
  });

  it("asks nothing without energy settings, and says where to set them up", async () => {
    const { hass, callWS, state } = home();
    state.xrayEnergy = { ...structuredClone(ENERGY), set_up: false };
    const { wrapper } = await mountPanel(hass, HOME);

    expect(asks(callWS, "spook/xray/always_on")).toBe(0);
    const empty = wrapper.find("[data-xray-always-on-empty=no_settings]");
    expect(empty.text()).toContain(said("no_settings.title"));
    expect(empty.find('a[href="/config/energy"]').exists()).toBe(true);
  });

  it("says a read that failed, and tries again on request", async () => {
    const { hass, callWS, state } = home();
    state.refuseXrayAlwaysOn = { code: "unknown_error", message: "No" };
    const { wrapper } = await mountPanel(hass, HOME);

    expect(wrapper.find("[data-xray-problem]").text()).toContain(
      "xray.problems.failed",
    );
    expect(wrapper.find("[data-xray-always-on-side]").exists()).toBe(false);

    state.refuseXrayAlwaysOn = undefined;
    await wrapper.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(asks(callWS, "spook/xray/always_on")).toBe(2);
    expect(wrapper.find("[data-xray-problem]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-always-on-side]").exists()).toBe(true);
  });

  it("says when the recorder cannot answer, and asks again on request", async () => {
    const { hass, callWS, state } = home({
      ...ALWAYS_ON,
      statistics: false,
      home: answer(null, { reason: "no_statistics" }),
    });
    const { wrapper } = await mountPanel(hass, HOME);

    const empty = wrapper.find("[data-xray-always-on-empty=no_statistics]");
    expect(empty.text()).toContain(said("no_statistics.title"));

    state.xrayAlwaysOn = structuredClone(ALWAYS_ON);
    await empty.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(asks(callWS, "spook/xray/always_on")).toBe(2);
    expect(wrapper.find("[data-xray-always-on-side]").exists()).toBe(true);
  });
});

describe("the whole home", () => {
  it("says what the home never goes below, and what I can place", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, HOME);

    const side = wrapper.find("[data-xray-always-on-side]");
    expect(side.find("[data-xray-always-on-home]").text()).toContain(
      said("home_line", { watts: "310 W" }),
    );
    expect(side.find("[data-xray-always-on-placed]").text()).toBe(
      said("placed", { value: "182 W" }),
    );
    expect(side.find("[data-xray-always-on-not-placed]").text()).toBe(
      said("not_placed", { value: "128 W" }),
    );
    expect(section(wrapper, "not_placed").text()).toContain(
      said("not_placed_text", { placed: "182 W", home: "310 W" }),
    );
  });

  it("says a part is missing when a counted meter has no number", async () => {
    const { hass } = home({
      ...ALWAYS_ON,
      part_missing: true,
      without_number: [
        { device: "pump", statistic: "sensor.pump_energy", reason: "unsteady" },
      ],
    });
    const { wrapper } = await mountPanel(hass, HOME);

    const side = wrapper.find("[data-xray-always-on-side]");
    // No bound either way: the numbers stay as they are, and the words say
    // a part is missing, with how many meters.
    expect(side.find("[data-xray-always-on-placed]").text()).toBe(
      said("placed", { value: "182 W" }),
    );
    expect(side.find("[data-xray-always-on-not-placed]").text()).toBe(
      said("not_placed", { value: "128 W" }),
    );
    const missing = side.find("[data-xray-always-on-part-missing]").text();
    expect(missing).toContain(said("part_missing"));
    expect(missing).toContain(said("part_missing_count", { count: 1 }));
    expect(side.text()).not.toContain("at_least");
    expect(side.text()).not.toContain("at_most");
  });

  it("says why the home has no number, naming the part it misses", async () => {
    const { hass } = home({
      ...ALWAYS_ON,
      home: answer(null, { reason: "home_parts_missing" }),
      home_missing: ["sensor.grid_import"],
    });
    const { wrapper } = await mountPanel(hass, HOME);

    expect(wrapper.find("[data-xray-always-on-home-reason]").text()).toBe(
      said("reason.home_parts_missing", {
        parts: "<component.spook.config_panel.xray.energy.always_on.part.grid>",
      }),
    );
  });

  it("names two parts it misses in one list", async () => {
    const { hass, state } = home({
      ...ALWAYS_ON,
      home: answer(null, { reason: "home_parts_missing" }),
      home_missing: ["sensor.grid_import", "sensor.sun_energy"],
    });
    state.xrayEnergy = {
      ...ENERGY,
      sources: [
        ...ENERGY.sources,
        {
          type: "solar",
          name: null,
          power: null,
          power_flows: {},
          energy: { solar: "sensor.sun_energy" },
          device: null,
          area: null,
        },
      ],
    };
    const { wrapper } = await mountPanel(hass, HOME);

    expect(wrapper.find("[data-xray-always-on-home-reason]").text()).toBe(
      said("reason.home_parts_missing", {
        parts:
          "<component.spook.config_panel.xray.energy.always_on.part.grid> and <component.spook.config_panel.xray.energy.always_on.part.solar>",
      }),
    );
  });

  it("puts each room's number on its tile, and why a room cannot tell", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, HOME);

    const living = wrapper.find("[data-xray-always-on-room=living]");
    expect(living.find("[data-xray-always-on-value]").text()).toBe("43W");
    expect(living.find("[data-xray-always-on-line]").text()).toBe(
      said("kwh_a_day", { value: "1.0" }),
    );

    const garden = wrapper.find("[data-xray-always-on-room=garden]");
    expect(garden.find("[data-xray-always-on-value]").exists()).toBe(false);
    const foot = garden.find("[data-xray-always-on-foot]");
    expect(foot.attributes("data-tone")).toBe("warn");
    expect(foot.text()).toContain("always_on.reason.unsteady");
    expect(garden.findAll(".xray-square[data-missing]")).toHaveLength(1);

    const hall = wrapper.find("[data-xray-always-on-room=hall]");
    expect(hall.attributes("data-nothing")).toBeDefined();
  });

  it("lists what is always on, meant to be on, and what cannot tell yet", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, HOME);

    const always = section(wrapper, "always_on").findAll(
      "[data-xray-always-on-device]",
    );
    expect(
      always.map((row) => row.attributes("data-xray-always-on-device")),
    ).toEqual(["media", "plug"]);
    expect(always[0]!.text()).toContain(
      '<component.spook.config_panel.xray.energy.always_on.device_in {"device":"Media cabinet","area":"Living room"}>',
    );

    expect(
      section(wrapper, "meant_on").find("[data-xray-always-on-row]").text(),
    ).toBe(said("meant_row", { watts: "25 W" }));
    // The number of a row is drawn in the colour, meant to be on too.
    expect(always[0]!.find("[data-xray-always-on-watts]").text()).toBe("42 W");
    expect(
      section(wrapper, "meant_on").find("[data-xray-always-on-watts]").text(),
    ).toBe("25 W");
    expect(
      section(wrapper, "cannot_tell")
        .find("[data-xray-always-on-watts]")
        .exists(),
    ).toBe(false);
    // How far its lowest hour moves, from the lows of the week.
    expect(
      section(wrapper, "cannot_tell").find("[data-xray-always-on-row]").text(),
    ).toBe(said("reason.unsteady_range", { low: "0 W", high: "61 W" }));
  });

  it("says from when a new meter can tell", async () => {
    const { hass } = home({
      ...ALWAYS_ON,
      devices: [
        alwaysOnDevice("pump", "garden", null, {
          reason: "too_new",
          from: "2026-12-08",
        }),
      ],
    });
    const { wrapper } = await mountPanel(hass, HOME);

    expect(
      section(wrapper, "cannot_tell").find("[data-xray-always-on-row]").text(),
    ).toBe(said("reason.too_new", { date: "Tuesday, December 8" }));
  });

  it("never says skip, and never a price", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, HOME);

    const text = wrapper.find("[data-xray-always-on]").text().toLowerCase();
    expect(text).not.toContain("skip");
    expect(text).not.toMatch(/€|\$|price|cost/);
  });
});

describe("no room yet", () => {
  it("says meters on no device beside the picture, with a part missing", async () => {
    const always = structuredClone(ALWAYS_ON);
    always.rooms.push({ area: null, part_missing: true, ...answer(9) });
    const fake = home(always);
    fake.state.xrayEnergy.meters.push({
      ...meter("helper", ""),
      device: null,
      area: null,
    });
    const { wrapper } = await mountPanel(fake.hass, HOME);
    await flushPromises();

    // No device in no room, so no corner: the side says their number.
    expect(wrapper.find("[data-xray-corner]").exists()).toBe(false);
    const line = wrapper.find(
      "[data-xray-always-on-side] [data-xray-always-on-no-room]",
    );
    expect(line.text()).toContain(said("side_no_room", { value: "9 W" }));
    expect(line.find("[data-xray-always-on-no-room-part-missing]").text()).toBe(
      said("room.part_missing_text"),
    );
  });

  it("draws a part missing in the corner of No room yet", async () => {
    const always = structuredClone(ALWAYS_ON);
    always.rooms.push({ area: null, part_missing: true, ...answer(12) });
    const fake = home(always);
    fake.state.xray = {
      ...fake.state.xray,
      devices: [
        ...fake.state.xray.devices,
        { ...device("media"), id: "spare", name: "Spare plug" },
      ],
      no_room: ["spare"],
    };
    fake.state.xrayEnergy.meters.push({ ...meter("spare", ""), area: null });
    const { wrapper } = await mountPanel(fake.hass, HOME);
    await flushPromises();

    const corner = wrapper.find("[data-xray-corner]");
    expect(corner.exists()).toBe(true);
    expect(corner.find("[data-xray-always-on-line]").text()).toBe(
      said("tile.line_part_missing", {
        kwh: said("kwh_a_day", { value: "0.3" }),
      }),
    );
    // The side says nothing of it: the corner does.
    expect(wrapper.find("[data-xray-always-on-no-room]").exists()).toBe(false);
  });
});

describe("meant to be on", () => {
  it("is said on the device page, never with a switch in the lists", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, HOME);

    expect(wrapper.find("[data-xray-always-on] [role=switch]").exists()).toBe(
      false,
    );
    expect(
      section(wrapper, "meant_on")
        .findAll("[data-xray-always-on-device]")
        .map((row) => row.attributes("data-xray-always-on-device")),
    ).toEqual(["fridge"]);
  });
});

describe("the small ones", () => {
  const many = (): XrayAlwaysOn => ({
    ...ALWAYS_ON,
    devices: [
      alwaysOnDevice("media", "living", 42),
      alwaysOnDevice("fridge", "kitchen", 31),
      alwaysOnDevice("pump", "garden", 29),
      alwaysOnDevice("bell", "hall", 6),
      alwaysOnDevice("plug", "living", 1),
      alwaysOnDevice("lamp", "living", 0.5),
    ],
  });

  it("fold into one row after the biggest, with their rooms", async () => {
    const { hass } = home(many());
    const { wrapper } = await mountPanel(hass, HOME);

    const always = section(wrapper, "always_on");
    expect(
      always
        .findAll("[data-xray-always-on-device]")
        .map((row) => row.attributes("data-xray-always-on-device")),
    ).toEqual(["media", "fridge", "pump"]);
    const folded = always.find("[data-xray-always-on-folded]");
    expect(folded.text()).toContain(
      said("folded", { count: 3, watts: "20 W" }),
    );
    expect(folded.text()).toContain("Hall, Living room");
    // The count says them all, folded or not.
    expect(always.find("h3").text()).toContain("6");
  });

  it("show by themselves when only one would fold", async () => {
    const { hass } = home({
      ...many(),
      devices: many().devices.slice(0, 4),
    });
    const { wrapper } = await mountPanel(hass, HOME);

    const always = section(wrapper, "always_on");
    expect(always.findAll("[data-xray-always-on-device]")).toHaveLength(4);
    expect(always.find("[data-xray-always-on-folded]").exists()).toBe(false);
  });
});

describe("the list", () => {
  it("puts the rooms biggest first, and the rooms that cannot tell apart", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=list&lens=energy&energy=always_on",
    );

    const list = wrapper.find("[data-xray-always-on-list]");
    expect(
      list
        .findAll("[data-xray-always-on-row]")
        .map((row) => row.attributes("data-xray-always-on-row")),
    ).toEqual(["living", "kitchen"]);
    expect(
      list.find("[data-xray-always-on-cannot-tell-room=garden]").text(),
    ).toContain(said("reason.unsteady"));

    // Named by a heading that is there.
    const named = list.attributes("aria-labelledby")!;
    expect(list.find(`#${named}`).text()).toContain(
      "<component.spook.config_panel.xray.energy.list.rooms>",
    );
  });

  it("names the list by the rooms I cannot tell when no room has a number", async () => {
    const always = structuredClone(ALWAYS_ON);
    always.rooms = always.rooms.map((room) => ({
      ...room,
      ...answer(null, { reason: "unsteady" }),
    }));
    const { hass } = home(always);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=list&lens=energy&energy=always_on",
    );

    const list = wrapper.find("[data-xray-always-on-list]");
    expect(list.findAll("[data-xray-always-on-row]")).toHaveLength(0);
    const named = list.attributes("aria-labelledby");
    expect(named).toBeDefined();
    expect(list.find(`#${named}`).text()).toContain(said("cannot_tell_title"));
  });
});

describe("Today", () => {
  it("says what of today went to what is always on, with the way there", async () => {
    const { hass } = home();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy&energy=today",
    );

    const line = wrapper.find("[data-xray-energy-always-on-today]");
    expect(line.text()).toContain(
      said("today_line", { kwh: "4.1 kWh", total: "9.6 kWh" }),
    );

    await line.find("[data-xray-energy-see-always-on]").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.energy).toBe("always_on");
  });

  it("says nothing of it without a number", async () => {
    const { hass, state } = home();
    state.xrayEnergyToday = { ...structuredClone(TODAY), always_on_kwh: null };
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=energy&energy=today",
    );

    expect(wrapper.find("[data-xray-energy-always-on-today]").exists()).toBe(
      false,
    );
  });
});

describe("a room", () => {
  const ROOM = "/xray/area/living?lens=energy&energy=always_on";

  it("says what it never goes below, and each device on the picture", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, ROOM);

    expect(wrapper.find("[data-xray-always-on-room-value]").text()).toContain(
      "43W",
    );
    const media = wrapper.find("[data-xray-always-on-device-tile=media]");
    expect(media.attributes("data-always")).toBeDefined();
    expect(media.find("[data-xray-always-on-value]").text()).toBe(
      said("room.tile_value", { watts: "42 W" }),
    );
    const lamp = wrapper.find("[data-xray-always-on-device-tile=lamp]");
    expect(lamp.attributes("data-role")).toBe("nothing");
  });

  it("draws a device by what it senses, the way Rooms does", async () => {
    // The plug measures power: drawn as a meter, not as any sensor.
    const { hass } = home(ALWAYS_ON, {
      plug: { domain: "sensor", device_class: "power" },
    });
    const { wrapper } = await mountPanel(hass, ROOM);
    await vi.dynamicImportSettled();
    await flushPromises();

    const meter = /d="([^"]+)"/.exec(
      icons.icons["meter-electric-outline"]!.body,
    )![1];
    expect(
      wrapper
        .find("[data-xray-always-on-device-tile=plug] svg path")
        .attributes("d"),
    ).toBe(meter);
  });

  it("lists only its own devices beside it", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, ROOM);

    const side = wrapper.find("[data-xray-always-on-room-side]");
    expect(
      side
        .findAll("[data-xray-always-on-device]")
        .map((row) => row.attributes("data-xray-always-on-device")),
    ).toEqual(["media", "plug"]);
    expect(side.find("[data-xray-always-on-say]").text()).toBe(
      said("room.say_most", { device: "Media cabinet", watts: "42 W" }),
    );
  });

  it("names the biggest one first, also when it belongs on", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/kitchen?lens=energy&energy=always_on",
    );

    expect(wrapper.find("[data-xray-always-on-say]").text()).toBe(
      said("room.say_most_meant", { device: "Fridge", watts: "25 W" }),
    );
  });

  it("says a part is missing beside it, also without a number", async () => {
    const { hass } = home({
      ...ALWAYS_ON,
      rooms: ALWAYS_ON.rooms.map((room) =>
        room.area === "living"
          ? { ...room, ...answer(null, { reason: "gaps" }), part_missing: true }
          : room,
      ),
    });
    const { wrapper } = await mountPanel(hass, ROOM);

    const side = wrapper.find("[data-xray-always-on-room-side]");
    expect(side.find("[data-xray-always-on-room-total]").exists()).toBe(false);
    expect(side.find("[data-xray-always-on-part-missing]").text()).toBe(
      said("room.part_missing_text"),
    );
  });

  it("says a read that failed, with the way to try again", async () => {
    const { hass, callWS, state } = home();
    state.refuseXrayAlwaysOn = { code: "unknown_error", message: "No" };
    const { wrapper } = await mountPanel(hass, ROOM);

    expect(wrapper.find("[data-xray-problem]").exists()).toBe(true);

    state.refuseXrayAlwaysOn = undefined;
    await wrapper.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(asks(callWS, "spook/xray/always_on")).toBe(2);
    expect(wrapper.find("[data-xray-always-on-room-side]").exists()).toBe(true);
  });
});
