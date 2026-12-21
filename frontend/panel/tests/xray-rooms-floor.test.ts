/**
 * One floor through the Rooms lens: its rooms, drawn the way the whole
 * home draws them, and beside them the floor's own numbers. The address
 * has no lens, the way Rooms has none anywhere.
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

const device = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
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
  ...overrides,
});

/**
 * Downstairs a kitchen with a lamp, a plug that is switched off and a
 * fridge that is not reachable, and a hallway with a sensor. Upstairs a
 * bedroom with a heater that is switched off too. The attic has no areas,
 * the shed is on no floor.
 */
const AREAS = [
  ["kitchen", "Kitchen", "down", ["lamp", "plug", "fridge"]],
  ["hallway", "Hallway", "down", ["sensor"]],
  ["bedroom", "Bedroom", "up", ["heater"]],
  ["shed", "Shed", null, ["pump"]],
] as const;

const overview = (): XrayOverview =>
  xrayOverview({
    floors: [
      { id: "attic", name: "Attic", level: 2 },
      { id: "up", name: "Upstairs", level: 1 },
      { id: "down", name: "Ground floor", level: 0 },
    ].map((floor, position) => ({
      ...floor,
      position,
      icon: null,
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
    devices: [
      device("lamp"),
      device("plug", { state: "disabled" }),
      device("fridge", { state: "unavailable" }),
      device("sensor"),
      device("heater", { state: "disabled" }),
      device("pump"),
    ],
    counts: {
      floors: 3,
      areas: AREAS.length,
      devices: 6,
      things: 6,
      entities: 9,
      hubs: 0,
      no_room: 0,
      services: 0,
      unavailable: 1,
      disabled: 2,
    },
  });

const house = () => {
  const fake = homeAssistant();
  fake.state.xray = overview();
  return fake;
};

const DOWN = "/xray/floor/down?view=picture";

describe("the Rooms page of one floor", () => {
  it("draws its rooms only", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    const rooms = wrapper
      .findAll("[data-xray-area]")
      .map((tile) => tile.attributes("href"));
    expect(rooms).toEqual(["/xray/area/kitchen", "/xray/area/hallway"]);
  });

  it("leads back to the whole home, keeping the view", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    const crumb = wrapper.find("[data-xray-crumb]");
    expect(crumb.text()).toContain("Ground floor");
    expect(crumb.find("a").attributes("href")).toBe("/xray?view=picture");
    // The crumb says where it is: no hidden whole home heading.
    expect(wrapper.find("[data-xray-whole-home]").exists()).toBe(false);
  });

  it("counts the floor at a glance, and leaves out what it has no number for", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    const glance = Object.fromEntries(
      wrapper
        .findAll("[data-xray-glance]")
        .map((item) => [
          item.attributes("data-xray-glance"),
          item.find("dd").text(),
        ]),
    );
    // Entities are counted for the whole home only. Never a zero for them.
    // Nor a count of one floor on that floor's own page.
    expect(glance).toEqual({
      areas: "2",
      devices: "4",
      hubs: "0",
      services: "0",
    });
  });

  it("speaks of the floor beside it, not of the whole home", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    const side = wrapper.find("[data-xray-side]");
    expect(side.text()).not.toContain("xray.side.greeting");
    // The plug, not the heater upstairs: it leads to this floor's list.
    const off = side.find("[data-xray-look=off] a");
    expect(off.text()).toContain('xray.side.off {"count":1}');
    expect(off.attributes("href")).toBe("/xray/floor/down?view=list&mark=off");
  });

  it("leads from what is not reachable to Problems on this floor", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    const unreachable = wrapper.find("[data-xray-look=unreachable]");
    expect(unreachable.text()).toContain('xray.side.unreachable {"count":1}');
    const link = unreachable.find("a");
    expect(link.attributes("href")).toBe(
      "/xray/floor/down?lens=problems&filter=unreachable",
    );
    expect(link.attributes("aria-label")).toContain(
      'xray.side.unreachable_link {"count":1}',
    );
  });

  it("shows the floor's switched off in its own list, under the floor", async () => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray/floor/down?view=list&mark=off",
    );
    await flushPromises();

    expect(router.currentRoute.value.query.mark).toBe("off");
    expect(wrapper.find("[data-xray-list-marked]").text()).toContain(
      'xray.list.marked.off {"count":1}',
    );
    expect(wrapper.find("[data-xray-crumb]").text()).toContain("Ground floor");
    // The intro is the whole home's.
    expect(wrapper.text()).not.toContain("xray.list.title");
  });

  it("lets go of a mark the floor has nothing for, even when another floor has", async () => {
    // The plug switched on again: only the heater upstairs is off.
    const fake = house();
    fake.state.xray = {
      ...overview(),
      devices: overview().devices.map((each) =>
        each.id === "plug" ? { ...each, state: "ok" as const } : each,
      ),
    };
    const { router } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=list&mark=off",
    );
    await flushPromises();

    expect(router.currentRoute.value.query).toEqual({ view: "list" });
  });

  it("says the floor is not there, for one the home does not have", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/xray/floor/gone");
    await flushPromises();

    const missing = wrapper.find("[data-xray-missing]");
    expect(missing.text()).toContain("xray.floor.missing.title");
    expect(missing.text()).toContain("xray.floor.missing.text");
    expect(missing.find("a").attributes("href")).toBe("/xray");
  });

  it("says a floor without areas has no rooms yet", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/xray/floor/attic");
    await flushPromises();

    const empty = wrapper.find("[data-xray-floor-empty]");
    expect(empty.text()).toContain("xray.floor.empty.title");
    expect(empty.text()).toContain("xray.floor.empty.text");
    expect(wrapper.find("[data-xray-missing]").exists()).toBe(false);
  });

  it("stays on the floor for every lens", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    const lens = (name: string) =>
      wrapper.find(`[data-xray-lens=${name}]`).attributes("href");
    expect(lens("rooms")).toBe(DOWN);
    expect(lens("who_uses")).toBe(`${DOWN}&lens=who_uses`);
    expect(lens("connections")).toBe(`${DOWN}&lens=connections`);
    expect(lens("energy")).toBe(`${DOWN}&lens=energy`);
    expect(lens("problems")).toBe(`${DOWN}&lens=problems`);
  });

  it("is led to from the name of the floor on the whole home", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/xray?view=picture");
    await flushPromises();

    const link = wrapper.find("[data-xray-floor-link=down]");
    expect(link.attributes("href")).toBe(DOWN);
    expect(link.attributes("aria-label")).toContain("xray.floor.open");
  });
});
