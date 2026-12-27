/**
 * One floor through the What uses it lens: its rooms with their marks, and
 * beside them what uses something on it. A place can use things on more
 * than one floor, so the floors never add up to the home.
 */
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

afterEach(() => {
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

/**
 * Downstairs a kitchen with a lamp in five automations, a fridge on a
 * dashboard and a plug nothing names, and a hallway with a sensor in one
 * automation. Upstairs a bedroom with a heater one script uses. The shed
 * is on no floor, its pump found nowhere.
 */
const AREAS = [
  ["kitchen", "Kitchen", "down", ["lamp", "fridge", "plug"]],
  ["hallway", "Hallway", "down", ["sensor"]],
  ["bedroom", "Bedroom", "up", ["heater"]],
  ["shed", "Shed", null, ["pump"]],
] as const;

const overview = (): XrayOverview =>
  xrayOverview({
    floors: [
      { id: "up", name: "Upstairs", level: 1, icon: null, areas: [] },
      { id: "down", name: "Ground floor", level: 0, icon: null, areas: [] },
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
      floors: 2,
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
  fake.state.xrayUsageCounts = {
    ...fake.state.xrayUsageCounts,
    things: {
      lamp: { direct: 5, through: 0, kinds: { automation: 5 } },
      fridge: { direct: 1, through: 0, kinds: { dashboard: 1 } },
      sensor: { direct: 1, through: 0, kinds: { automation: 1 } },
      heater: { direct: 1, through: 0, kinds: { script: 1 } },
    },
    areas: {
      kitchen: {
        direct: 6,
        through: 0,
        kinds: { automation: 5, dashboard: 1 },
      },
      hallway: { direct: 1, through: 0, kinds: { automation: 1 } },
      bedroom: { direct: 1, through: 0, kinds: { script: 1 } },
    },
    // The automation on the sensor is one of the lamp's five: the floor
    // counts it once. One more names the floor itself.
    floors: {
      down: { direct: 6, through: 1, kinds: { automation: 6, dashboard: 1 } },
      up: { direct: 1, through: 0, kinds: { script: 1 } },
    },
    places: 9,
    kinds: { automation: 7, script: 1, dashboard: 1 },
  };
  return fake;
};

type Wrapper = Awaited<ReturnType<typeof mountPanel>>["wrapper"];

const side = (wrapper: Wrapper) => wrapper.find("aside[data-xray-uses-side]");

const DOWN = "/xray/floor/down?view=picture&lens=who_uses";

describe("the What uses it page of one floor", () => {
  it("draws its rooms only, with their marks", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    for (const area of ["kitchen", "hallway"]) {
      expect(wrapper.find(`[data-xray-uses-room=${area}]`).exists()).toBe(true);
    }
    for (const area of ["bedroom", "shed"]) {
      expect(wrapper.find(`[data-xray-uses-room=${area}]`).exists()).toBe(
        false,
      );
    }
    const kitchen = wrapper.find("[data-xray-uses-room=kitchen]");
    expect(
      kitchen
        .findAll("[data-xray-uses-thing]")
        .map((thing) => thing.attributes("data-use")),
    ).toEqual(["lots", "used", "nowhere"]);
  });

  it("counts only this floor in its legend", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    // The lamp, the fridge and the sensor; the plug. Not the heater, nor
    // the pump.
    const legend = wrapper.find('ul[aria-label*="uses.legend.label"]');
    expect(legend.text()).toContain('xray.uses.legend.used_count {"count":3}>');
    expect(legend.text()).toContain(
      'xray.uses.legend.nowhere_count {"count":1}>',
    );
  });

  it("leads back to the whole home, keeping the lens and the view", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    const crumb = wrapper.find("[data-xray-crumb]");
    expect(crumb.text()).toContain("Ground floor");
    expect(crumb.find("a").attributes("href")).toBe(
      "/xray?view=picture&lens=who_uses",
    );
    // The crumb says where it is: no hidden whole home heading.
    expect(wrapper.find("[data-xray-whole-home]").exists()).toBe(false);
  });

  it("says the floor's numbers beside it, each with its label", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    const words = side(wrapper);
    expect(words.find("h2").text()).toBe("Ground floor");
    // The lead has no number in it.
    expect(words.find("[data-xray-uses-lead]").text()).toBe(
      "<component.spook.config_panel.xray.uses.floor.lead>",
    );
    expect(words.find("[data-xray-uses-floor-used]").text()).toBe(
      '<component.spook.config_panel.xray.uses.floor.used {"used":3,"total":4}>',
    );
    expect(words.find("[data-xray-uses-floor-nowhere]").text()).toBe(
      '<component.spook.config_panel.xray.uses.floor.nowhere {"count":1}>',
    );
    expect(words.find("[data-xray-uses-floor-places]").text()).toBe(
      '<component.spook.config_panel.xray.uses.floor.places {"count":7}>',
    );
  });

  it("speaks of this floor's devices, never of all of yours", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/up?view=picture&lens=who_uses",
    );
    await flushPromises();

    // Upstairs, the heater is the one device, and a script uses it.
    const said = side(wrapper).find("[data-xray-uses-say]").text();
    expect(said).toContain(
      "<component.spook.config_panel.xray.uses.floor.say_every>",
    );
    expect(said).not.toContain("xray.uses.side.say_every");
  });

  it("says the places by kind of the floor, not of the whole home", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    const kinds = side(wrapper).findAll("[data-xray-uses-kind]");
    expect(
      kinds.map((kind) => [
        kind.attributes("data-xray-uses-kind"),
        kind.find("span").text(),
      ]),
    ).toEqual([
      ["automation", "6"],
      ["dashboard", "1"],
    ]);
  });

  it("says zero for a floor nothing uses, also one with the ID constructor", async () => {
    const fake = house();
    const home = fake.state.xray;
    fake.state.xray = {
      ...home,
      floors: home.floors.map((floor) =>
        floor.id === "down" ? { ...floor, id: "constructor" } : floor,
      ),
      areas: home.areas.map((area) =>
        area.floor === "down" ? { ...area, floor: "constructor" } : area,
      ),
    };
    fake.state.xrayUsageCounts = { ...fake.state.xrayUsageCounts, floors: {} };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/constructor?view=picture&lens=who_uses",
    );
    await flushPromises();

    expect(side(wrapper).find("[data-xray-uses-floor-places]").text()).toBe(
      '<component.spook.config_panel.xray.uses.floor.places {"count":0}>',
    );
  });

  it("says a place can use things on other floors, and what I could not read is the whole home's", async () => {
    const fake = house();
    fake.state.xrayUsageCounts.not_read.unsure = [
      {
        kind: "automation",
        id: "automation.every_light",
        name: "Every light",
        unsure: ["goes_through_many"],
      },
    ];
    const { wrapper } = await mountPanel(fake.hass, DOWN);
    await flushPromises();

    const words = side(wrapper);
    expect(words.find("[data-xray-uses-floor-apart]").text()).toBe(
      "<component.spook.config_panel.xray.uses.floor.apart>",
    );
    expect(words.text()).toContain("xray.uses.device.home_title");
    expect(words.text()).toContain("xray.uses.floor.home_lead");
  });

  it("keeps the whole home's words as they are", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );
    await flushPromises();

    const words = side(wrapper);
    expect(words.find("[data-xray-uses-floor-apart]").exists()).toBe(false);
    expect(words.find("[data-xray-uses-floor-used]").exists()).toBe(false);
    expect(
      words
        .findAll("[data-xray-uses-kind]")
        .map((kind) => kind.attributes("data-xray-uses-kind")),
    ).toEqual(["automation", "script", "dashboard"]);
  });

  it("puts the floor's words beside the list too, with its rooms only", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=list&lens=who_uses",
    );
    await flushPromises();

    expect(side(wrapper).find("[data-xray-uses-floor-used]").exists()).toBe(
      true,
    );
    expect(wrapper.find("[data-xray-crumb]").text()).toContain("Ground floor");
    const rows = wrapper
      .findAll("[data-xray-uses-row]")
      .map((row) => row.attributes("data-xray-uses-row"));
    expect(rows).toEqual(["kitchen", "hallway"]);
  });

  it("says the floor is not there, for one the home does not have", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/gone?view=picture&lens=who_uses",
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-missing]").text()).toContain(
      "xray.uses.floor.missing_title",
    );
  });

  it("stays on the floor for every lens", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    const lens = (name: string) =>
      wrapper.find(`[data-xray-lens=${name}]`).attributes("href");
    expect(lens("connections")).toBe(
      "/xray/floor/down?view=picture&lens=connections",
    );
    expect(lens("energy")).toBe("/xray/floor/down?view=picture&lens=energy");
    expect(lens("rooms")).toBe("/xray/floor/down?view=picture");
    expect(lens("problems")).toBe(
      "/xray/floor/down?view=picture&lens=problems",
    );
  });

  it("leads from a room to that room, keeping the lens as the address has it", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    expect(
      wrapper.find("[data-xray-uses-room=kitchen]").attributes("href"),
    ).toBe("/xray/area/kitchen?view=picture&lens=who_uses");
  });

  it("is led to from the name of the floor on the whole home", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-floor-link=down]").attributes("href")).toBe(
      DOWN,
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
    // A floor without areas keeps its page: the floor's name beside it
    // holds the focus.
    ["its last area leaves", "empty", "[data-xray-uses-title]"],
    ["it is removed", "gone", "[data-xray-missing] h2"],
  ] as const)(
    "moves to the title of what is left when %s while its list has it",
    async (_what, how, title) => {
      const fake = house();
      const { wrapper } = await mountPanel(
        fake.hass,
        "/xray/floor/down?view=list&lens=who_uses",
      );
      await flushPromises();
      const room = wrapper.find("[data-xray-uses-list] a");
      (room.element as HTMLElement).focus();
      expect(document.activeElement).toBe(room.element);

      fake.state.xray = changed(how);
      fake.tickXray({ changed: ["areas", "floors"], areas: [] });
      await flushPromises();

      expect(wrapper.find(title).exists()).toBe(true);
      expect(document.activeElement).toBe(wrapper.find(title).element);
    },
  );

  it("keeps what uses a floor once it has no areas: a place can use the floor itself", async () => {
    const fake = house();
    fake.state.xray = changed("empty");
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=picture&lens=who_uses",
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-floor-empty]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-uses-title]").text()).toBe("Ground floor");
    expect(wrapper.find("[data-xray-uses-floor-places]").exists()).toBe(true);
  });
});
