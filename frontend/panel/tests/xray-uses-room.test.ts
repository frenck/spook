/**
 * One room through the What uses it lens: each device with its mark, and
 * beside it what uses something here, or what uses the device picked. A
 * place can use things in more than one room, so the rooms never add up
 * to the home.
 */
import type { XrayArea } from "@spook/shared/websocket/xray-area";
import type { XrayImpactPlace } from "@spook/shared/websocket/xray-impact";
import type {
  XrayArea as XrayOverviewArea,
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";
import { areaDevice } from "./xray-area-fixtures";

afterEach(() => {
  document.body.innerHTML = "";
});
enableAutoUnmount(afterEach);

const ADMIN = { id: "frenck", name: "Frenck", is_admin: true };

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
 * dashboard and a plug nothing names, and a guests switch here without a
 * device. The shed is on no floor and outside, its pump found nowhere.
 */
const AREAS = [
  ["kitchen", "Kitchen", "down", ["lamp", "fridge", "plug"]],
  ["shed", "Shed", null, ["pump"]],
] as const;

const overviewArea = ([id, name, floor, devices]: (typeof AREAS)[number]) =>
  ({
    id,
    name,
    floor,
    icon: null,
    outside: id === "shed",
    outside_from: id === "shed" ? "area" : null,
    devices: [...devices],
  }) satisfies XrayOverviewArea;

const overview = (): XrayOverview =>
  xrayOverview({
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
    areas: AREAS.map(overviewArea),
    devices: AREAS.flatMap(([, , , devices]) => devices).map(device),
  });

/** What `spook/xray/area` answers for a room of the overview. */
const roomAnswer = (home: XrayOverview, areaId: string): XrayArea => {
  const area = home.areas.find((each) => each.id === areaId)!;
  return {
    area: { id: area.id, name: area.name, floor: area.floor, icon: null },
    devices: area.devices.map((id) =>
      areaDevice(id, {
        name: home.devices.find((each) => each.id === id)!.name,
      }),
    ),
    entities:
      areaId === "kitchen"
        ? [
            {
              entity_id: "input_boolean.guests",
              name: "Guests",
              domain: "input_boolean",
              icon: null,
            },
          ]
        : [],
    links: [],
    others: {},
  };
};

const house = () => {
  const fake = homeAssistant();
  fake.hass.user = ADMIN;
  fake.state.xray = overview();
  fake.state.xrayUsageCounts = {
    ...fake.state.xrayUsageCounts,
    things: {
      lamp: { direct: 5, through: 0, kinds: { automation: 5 } },
      fridge: { direct: 1, through: 0, kinds: { dashboard: 1 } },
    },
    // One automation only names the guests switch: the kitchen counts it,
    // no device of it does.
    areas: {
      kitchen: {
        direct: 7,
        through: 0,
        kinds: { automation: 6, dashboard: 1 },
      },
    },
    floors: {
      down: { direct: 7, through: 0, kinds: { automation: 6, dashboard: 1 } },
    },
    places: 7,
    kinds: { automation: 6, dashboard: 1 },
  };
  const faked = fake.callWS.getMockImplementation()!;
  fake.callWS.mockImplementation((async (message: Record<string, unknown>) =>
    message.type === "spook/xray/area"
      ? structuredClone(roomAnswer(fake.state.xray, String(message.area_id)))
      : faked(message)) as typeof faked);
  return fake;
};

type Wrapper = Awaited<ReturnType<typeof mountPanel>>["wrapper"];

const side = (wrapper: Wrapper) => wrapper.find("aside[data-xray-uses-side]");

const asks = (
  callWS: ReturnType<typeof homeAssistant>["callWS"],
  type: string,
) => callWS.mock.calls.filter(([message]) => message.type === type);

const KITCHEN = "/xray/area/kitchen?view=picture&lens=who_uses";

describe("the What uses it page of one room", () => {
  it("draws an empty room something uses, and says what uses it, as the tool does", async () => {
    const fake = house();
    const hall = (id: string): XrayOverviewArea => ({
      ...overviewArea(AREAS[0]),
      id,
      name: id[0]!.toUpperCase() + id.slice(1),
      devices: [],
    });
    fake.state.xray = {
      ...fake.state.xray,
      floors: fake.state.xray.floors.map((floor) => ({
        ...floor,
        areas: [...floor.areas, "hall", "attic"],
      })),
      areas: [...fake.state.xray.areas, hall("hall"), hall("attic")],
    };
    // An automation turns on the lights of the hall by area; the hall has
    // no device yet. Nothing names the attic.
    fake.state.xrayUsageCounts = {
      ...fake.state.xrayUsageCounts,
      areas: {
        ...fake.state.xrayUsageCounts.areas,
        hall: { direct: 0, through: 1, kinds: { automation: 1 } },
      },
    };

    const used = await mountPanel(
      fake.hass,
      "/xray/area/hall?view=picture&lens=who_uses",
    );
    await flushPromises();
    expect(used.wrapper.find("[data-xray-empty]").exists()).toBe(false);
    expect(side(used.wrapper).find("[data-xray-uses-room-places]").text()).toBe(
      '<component.spook.config_panel.xray.uses.room.places {"count":1}>',
    );
    used.wrapper.unmount();

    const unused = await mountPanel(
      fake.hass,
      "/xray/area/attic?view=picture&lens=who_uses",
    );
    await flushPromises();
    expect(unused.wrapper.find("[data-xray-empty]").exists()).toBe(true);
  });

  it("is offered inside a room, and asks for the counts only there", async () => {
    const { hass, callWS } = house();
    const { wrapper } = await mountPanel(hass, KITCHEN);
    await flushPromises();

    expect(
      wrapper.find("[data-xray-lens=who_uses]").attributes("aria-current"),
    ).toBe("page");
    expect(asks(callWS, "spook/xray/usage_counts")).toHaveLength(1);
  });

  it("never asks for the counts under Rooms", async () => {
    const { hass, callWS } = house();
    await mountPanel(hass, "/xray/area/kitchen?view=picture");
    await flushPromises();

    expect(asks(callWS, "spook/xray/usage_counts")).toHaveLength(0);
  });

  it("marks each device by what uses it, in words too", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, KITCHEN);
    await flushPromises();

    const tiles = wrapper.findAll("[data-xray-device]");
    expect(tiles.map((tile) => tile.attributes("data-use"))).toEqual([
      "used",
      "lots",
      "nowhere",
    ]);
    // The marks of Rooms step aside: they answer another question.
    expect(tiles.every((tile) => !tile.attributes("data-mark"))).toBe(true);
    expect(tiles.map((tile) => tile.find(".xray-node-sub").text())).toEqual([
      '<component.spook.config_panel.xray.uses.room.tile.used {"count":1}>',
      '<component.spook.config_panel.xray.uses.room.tile.used {"count":5}>',
      "<component.spook.config_panel.xray.uses.room.tile.nowhere>",
    ]);
    expect(tiles[2]!.attributes("aria-label")).toContain(
      "xray.uses.room.device.nowhere",
    );
    expect(tiles[1]!.attributes("aria-label")).toContain(
      'xray.uses.room.device.used {"count":5}',
    );
  });

  it("keeps the marks of Rooms under Rooms", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, "/xray/area/kitchen");
    await flushPromises();

    const tiles = wrapper.findAll("[data-xray-device]");
    expect(
      tiles.every((tile) => tile.attributes("data-use") === undefined),
    ).toBe(true);
    expect(tiles.every((tile) => tile.attributes("data-mark"))).toBe(true);
  });

  it("counts the tiles it draws: no device without a tile, none twice", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, KITCHEN);
    await flushPromises();

    const tiles = wrapper.findAll("[data-xray-device]").length;
    expect(side(wrapper).find("[data-xray-uses-room-used]").text()).toBe(
      `<component.spook.config_panel.xray.uses.room.used {"used":2,"total":${tiles}}>`,
    );
  });

  it("says the room's numbers beside it, each with its label", async () => {
    const fake = house();
    // A disabled automation: what I could not read is the whole home's.
    fake.state.xrayUsageCounts.not_read.disabled = { automation: 1, script: 0 };
    const { wrapper } = await mountPanel(fake.hass, KITCHEN);
    await flushPromises();

    const words = side(wrapper);
    expect(words.find("h2").text()).toBe("Kitchen");
    expect(words.find("[data-xray-uses-lead]").text()).toBe(
      "<component.spook.config_panel.xray.uses.room.lead>",
    );
    expect(words.find("[data-xray-uses-room-nowhere]").text()).toBe(
      '<component.spook.config_panel.xray.uses.room.nowhere {"count":1}>',
    );
    expect(words.find("[data-xray-uses-room-places]").text()).toBe(
      '<component.spook.config_panel.xray.uses.room.places {"count":7}>',
    );
    // The guests switch has no device, so no tile and no mark: said apart.
    expect(words.find("[data-xray-uses-room-loose]").text()).toBe(
      '<component.spook.config_panel.xray.uses.room.loose {"count":1}>',
    );
    expect(
      words.findAll("[data-xray-uses-kind]").map((kind) => kind.text()),
    ).toEqual([
      "6<component.spook.config_panel.xray.uses.kind_names.automation>",
      "1<component.spook.config_panel.xray.uses.kind_names.dashboard>",
    ]);
    // Said beside the loose line: they count for the places too.
    expect(words.find("[data-xray-uses-room-apart]").text()).toBe(
      "<component.spook.config_panel.xray.uses.room.apart> <component.spook.config_panel.xray.uses.room.apart_loose>",
    );
    expect(words.text()).toContain("xray.uses.room.home_lead");
  });

  it("names the things used the most without the room the page is about", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, KITCHEN);
    await flushPromises();

    const most = side(wrapper).findAll("[data-xray-uses-most] strong");
    expect(most.map((thing) => thing.text())).toEqual(["Lamp", "Fridge"]);
  });

  it("keeps the room beside each thing on a floor, and the chips in its legend", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=who_uses",
    );
    await flushPromises();

    const most = side(wrapper).findAll("[data-xray-uses-most] strong");
    expect(most[0]!.text()).toBe(
      '<component.spook.config_panel.xray.uses.side.thing_in {"device":"Lamp","area":"Kitchen"}>',
    );
    expect(
      wrapper.findAll("[data-xray-uses-legend] [data-sample]"),
    ).toHaveLength(3);
    expect(wrapper.find("[data-xray-uses-legend] [data-room]").exists()).toBe(
      false,
    );
  });

  it("says no loose line for a room with only devices", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/shed?view=picture&lens=who_uses",
    );
    await flushPromises();

    expect(side(wrapper).find("[data-xray-uses-room-loose]").exists()).toBe(
      false,
    );
    // Nor the sentence about them: the shed has none.
    expect(side(wrapper).find("[data-xray-uses-room-apart]").text()).toBe(
      "<component.spook.config_panel.xray.uses.room.apart>",
    );
  });

  it("says what is found nowhere as a fact, with nothing to do about it", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/shed?view=picture&lens=who_uses",
    );
    await flushPromises();

    const words = side(wrapper);
    expect(words.find("[data-xray-uses-room-used]").text()).toBe(
      '<component.spook.config_panel.xray.uses.room.used {"used":0,"total":1}>',
    );
    const nowhere = words.find("[data-xray-uses-nowhere]");
    expect(nowhere.exists()).toBe(true);
    expect(nowhere.findAll("a, button")).toHaveLength(0);
  });

  it("marks a hub found only through what is behind it, and says so", async () => {
    const fake = house();
    // The plug has a meter behind it that two automations name; the lamp
    // is a hub with its own use as well.
    fake.state.xrayUsageCounts = {
      ...fake.state.xrayUsageCounts,
      behind: {
        plug: { places: 2, kinds: { automation: 2 } },
        lamp: { places: 3, kinds: { automation: 3 } },
      },
    };
    const { wrapper } = await mountPanel(fake.hass, KITCHEN);
    await flushPromises();

    const tiles = wrapper.findAll("[data-xray-device]");
    expect(tiles.map((tile) => tile.attributes("data-use"))).toEqual([
      "used",
      "lots",
      "behind",
    ]);
    expect(tiles[2]!.find(".xray-node-sub").text()).toBe(
      '<component.spook.config_panel.xray.uses.room.tile.behind {"count":2}>',
    );
    expect(tiles[2]!.attributes("aria-label")).toContain(
      'xray.uses.room.device.behind {"count":2}',
    );
    // Its own use stays the line of a hub with both; the label says both.
    expect(tiles[1]!.find(".xray-node-sub").text()).toBe(
      '<component.spook.config_panel.xray.uses.room.tile.used {"count":5}>',
    );
    expect(tiles[1]!.attributes("aria-label")).toContain(
      'xray.uses.room.device.behind_also {"count":3}',
    );

    // Found nowhere still: the counts stay the tool's.
    expect(side(wrapper).find("[data-xray-uses-room-nowhere]").text()).toBe(
      '<component.spook.config_panel.xray.uses.room.nowhere {"count":1}>',
    );
    expect(side(wrapper).find("[data-xray-uses-room-behind]").text()).toBe(
      '<component.spook.config_panel.xray.uses.side.nowhere_behind {"count":1}>',
    );
    const legend = wrapper.find("[data-xray-uses-legend]");
    expect(legend.find("[data-xray-legend-behind]").text()).toBe(
      '<component.spook.config_panel.xray.uses.legend.behind_count {"count":1}>',
    );
    expect(
      legend
        .findAll("[data-sample][data-room]")
        .map((sample) => sample.attributes("data-use")),
    ).toEqual(["used", "nowhere", "behind", "lots"]);
  });

  it("says nothing extra without a hub found through what is behind it", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, KITCHEN);
    await flushPromises();

    expect(wrapper.find("[data-xray-legend-behind]").exists()).toBe(false);
    expect(side(wrapper).find("[data-xray-uses-room-behind]").exists()).toBe(
      false,
    );
  });

  it("brings its own legend, with the room's counts", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, KITCHEN);
    await flushPromises();

    const legend = wrapper.find("[data-xray-uses-legend]");
    expect(legend.text()).toContain('xray.uses.legend.used_count {"count":2}');
    expect(legend.text()).toContain(
      'xray.uses.legend.nowhere_count {"count":1}',
    );
    expect(wrapper.find("[data-legend=unreachable]").exists()).toBe(false);
    // Its samples are drawn like the room's tiles, not the floor's chips.
    expect(
      legend
        .findAll("[data-sample][data-room]")
        .map((sample) => sample.attributes("data-use")),
    ).toEqual(["used", "nowhere", "lots"]);
  });

  it("says zero places for a room nothing uses, also one with the ID constructor", async () => {
    const fake = house();
    fake.state.xray = {
      ...fake.state.xray,
      areas: fake.state.xray.areas.map((area) =>
        area.id === "shed" ? { ...area, id: "constructor" } : area,
      ),
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/area/constructor?view=picture&lens=who_uses",
    );
    await flushPromises();

    expect(side(wrapper).find("[data-xray-uses-room-places]").text()).toBe(
      '<component.spook.config_panel.xray.uses.room.places {"count":0}>',
    );
  });
});

describe("a device picked in the room", () => {
  it("says what uses that device beside the room, and closes again", async () => {
    const { hass, callWS } = house();
    const { wrapper, router } = await mountPanel(hass, KITCHEN);
    await flushPromises();

    await wrapper.findAll("[data-xray-device]")[1]!.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.device).toBe("lamp");
    expect(
      asks(callWS, "spook/xray/impact").map(([message]) => message.device_id),
    ).toEqual(["lamp"]);

    const picked = wrapper.find("[data-xray-impact-side]");
    expect(picked.find("h2").text()).toBe("Lamp");
    expect(picked.text()).toContain("Kitchen, Ground floor");
    expect(wrapper.find("aside[data-xray-uses-side]").exists()).toBe(false);
    expect(picked.find("[data-xray-impact-way-home]").attributes("href")).toBe(
      "/xray/device/lamp?view=picture",
    );

    await picked.find("[data-xray-impact-close]").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.device).toBeUndefined();
    expect(wrapper.find("aside[data-xray-uses-side]").exists()).toBe(true);
  });

  it("says the side's first words over its chips too, from the same reading", async () => {
    const { hass, state } = house();
    const used = (id: string): XrayImpactPlace => ({
      id,
      name: id,
      edit_url: null,
      off: null,
      blueprint: null,
      device: true,
      entities: [],
      through: [],
      unsure: [],
      roles: [],
    });
    state.xrayImpact.uses.automation = [used("night"), used("away")];
    state.xrayImpact.uses.scene = [used("movie")];
    const { wrapper } = await mountPanel(hass, `${KITCHEN}&device=lamp`);
    await flushPromises();

    const strip = wrapper.find("[data-xray-open-says]");
    const said = wrapper.find("[data-xray-impact-say] p").text();
    expect(said).toContain("xray.uses.side.used_by");
    expect(strip.text()).toBe(said);
    // Without entities the lamp opens anyway: for these words.
    expect(wrapper.find("[data-xray-open]").exists()).toBe(true);
  });

  it("says found nowhere over the chips as the side does", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, `${KITCHEN}&device=plug`);
    await flushPromises();

    const said = wrapper.find("[data-xray-impact-say] p").text();
    expect(said).toContain("xray.uses.side.nowhere_short");
    expect(wrapper.find("[data-xray-open-says]").text()).toBe(said);
    expect(wrapper.find("[data-xray-open-lead]").findAll("a")).toHaveLength(0);
  });

  it("keeps its words when the pick moves to a twin of the same tile", async () => {
    const fake = house();
    // A second integration sees the lamp too: both IDs open the one tile.
    const faked = fake.callWS.getMockImplementation()!;
    fake.callWS.mockImplementation((async (
      message: Record<string, unknown>,
    ) => {
      const answer = await faked(message);
      if (message.type === "spook/xray/area" && message.area_id === "kitchen") {
        (answer as XrayArea).devices.push(
          areaDevice("lamp-hue", { name: "Lamp", twin_of: "lamp" }),
        );
      }
      return answer;
    }) as typeof faked);
    const { wrapper, router } = await mountPanel(
      fake.hass,
      `${KITCHEN}&device=lamp`,
    );
    await flushPromises();
    const said = wrapper.find("[data-xray-impact-say] p").text();
    expect(wrapper.find("[data-xray-open-says]").text()).toBe(said);

    await router.push(`${KITCHEN}&device=lamp-hue`);
    await flushPromises();
    expect(wrapper.find("[data-xray-open-says]").text()).toBe(said);
  });

  it("says what leans on a hub picked in the room, as its page does", async () => {
    const { hass, state } = house();
    // Nothing names the plug itself, but the fridge is behind it.
    state.xrayImpact.behind.devices = ["fridge"];
    const { wrapper, router } = await mountPanel(
      hass,
      `${KITCHEN}&device=plug`,
    );
    await flushPromises();

    const side = wrapper.find("[data-xray-uses-room-device]");
    expect(side.find("[data-xray-hub-side]").exists()).toBe(true);
    expect(side.find("[data-xray-impact-side]").exists()).toBe(false);
    const said = side.find("[data-xray-hub-say] p").text();
    expect(said).toContain("xray.uses.hub.say.");
    expect(said).not.toContain("nowhere");
    expect(wrapper.find("[data-xray-open-says]").text()).toBe(said);

    await side.find("[data-xray-hub-close]").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.device).toBeUndefined();
  });

  it("says how many name a device behind a picked hub places use itself", async () => {
    const fake = house();
    // The lamp is a hub as well: five automations name it, and some name
    // a device behind it.
    const behindRow = (id: string, anotherNetwork = false) => ({
      id,
      name: id,
      edit_url: null,
      off: null,
      blueprint: null,
      device: true,
      entities: [],
      through: [],
      unsure: [],
      roles: [],
      another_network: anotherNetwork,
    });
    fake.state.xrayImpact.behind.devices = ["fridge"];
    // The fridge only past a twin in another network: never counted.
    fake.state.xrayImpact.behind.uses.automation = [
      behindRow("morning"),
      behindRow("night"),
      behindRow("away", true),
    ];
    // The counts were asked a moment later: one more since. The line
    // follows the answer its total above comes from, never contradicts it.
    fake.state.xrayUsageCounts = {
      ...fake.state.xrayUsageCounts,
      behind: { lamp: { places: 3, kinds: { automation: 3 } } },
    };
    const { wrapper } = await mountPanel(fake.hass, `${KITCHEN}&device=lamp`);
    await flushPromises();

    const side = wrapper.find("[data-xray-uses-room-device]");
    expect(side.find("[data-xray-hub-side]").exists()).toBe(true);
    // Right under the total it is part of.
    const said = side.find("[data-xray-hub-say]").element;
    expect(said.nextElementSibling).toBe(
      side.find("[data-xray-uses-room-device-behind]").element,
    );
    expect(side.find("[data-xray-uses-room-device-behind]").text()).toBe(
      '<component.spook.config_panel.xray.uses.room.device.behind_of {"count":2}>',
    );
  });

  it("leaves that line to a hub found only through what is behind it", async () => {
    const fake = house();
    fake.state.xrayImpact.behind.devices = ["fridge"];
    fake.state.xrayUsageCounts = {
      ...fake.state.xrayUsageCounts,
      behind: { plug: { places: 2, kinds: { automation: 2 } } },
    };
    const { wrapper } = await mountPanel(fake.hass, `${KITCHEN}&device=plug`);
    await flushPromises();

    const side = wrapper.find("[data-xray-uses-room-device]");
    expect(side.find("[data-xray-hub-side]").exists()).toBe(true);
    // Its own page says what leans on it: that is this count.
    expect(side.find("[data-xray-uses-room-device-behind]").exists()).toBe(
      false,
    );
    // Unused, the slot leaves nothing: what goes quiet follows the words.
    expect(side.find("[data-xray-hub-say]").element.nextElementSibling).toBe(
      side.find("[data-xray-hub-quiet]").element,
    );
  });

  it("leads from the words over the chips to the side, by focus", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, `${KITCHEN}&device=lamp`);
    await flushPromises();

    const way = wrapper.find("[data-xray-open-side]");
    expect(way.text()).toBe(
      "<component.spook.config_panel.xray.uses.room.device.side>",
    );
    await way.trigger("click");
    expect(document.activeElement).toBe(
      wrapper.find("[data-xray-uses-room-device]").element,
    );
  });

  it("keeps focus on the side when what uses the device arrives", async () => {
    const fake = house();
    // What uses the lamp answers only when let go: until then, the side
    // says it is looking.
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const faked = fake.callWS.getMockImplementation()!;
    fake.callWS.mockImplementation((async (
      message: Record<string, unknown>,
    ) => {
      if (message.type === "spook/xray/impact") {
        await held;
      }
      return faked(message);
    }) as typeof faked);
    const { wrapper } = await mountPanel(fake.hass, `${KITCHEN}&device=lamp`);
    await flushPromises();

    const side = wrapper.find("[data-xray-uses-room-device]");
    expect(side.find("[data-xray-loading]").exists()).toBe(true);
    await wrapper.find("[data-xray-open-side]").trigger("click");
    expect(document.activeElement).toBe(side.element);

    answer();
    await flushPromises();
    expect(side.find("[data-xray-impact-side]").exists()).toBe(true);
    expect(document.activeElement).toBe(side.element);
  });

  it("has no words over the chips under Rooms", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/kitchen?view=picture&device=lamp",
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-open-lead]").exists()).toBe(false);
    // The lamp has no entities: under Rooms nothing opens for it.
    expect(wrapper.find("[data-xray-open]").exists()).toBe(false);
  });

  it("closes on Escape, like under Rooms", async () => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(
      hass,
      `${KITCHEN}&device=lamp`,
    );
    await flushPromises();
    expect(wrapper.find("[data-xray-impact-side]").exists()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(router.currentRoute.value.query.device).toBeUndefined();
  });
});

describe("the way in and out of a room", () => {
  it("keeps the outside switch beside an outside room", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/shed?view=picture&lens=who_uses",
    );
    await flushPromises();

    const outside = side(wrapper).find("[data-xray-outside]");
    expect(outside.find("[role=switch]").attributes("aria-checked")).toBe(
      "true",
    );
  });

  it("holds the switch on for a room outside by its floor", async () => {
    const fake = house();
    fake.state.xray = {
      ...fake.state.xray,
      floors: fake.state.xray.floors.map((floor) => ({
        ...floor,
        outside: true,
      })),
      areas: fake.state.xray.areas.map((area) =>
        area.id === "kitchen"
          ? { ...area, outside: true, outside_from: "floor" as const }
          : area,
      ),
    };
    const { wrapper } = await mountPanel(fake.hass, KITCHEN);
    await flushPromises();

    const toggle = side(wrapper).find("[data-xray-outside] [role=switch]");
    expect(toggle.attributes("aria-checked")).toBe("true");
    expect(toggle.attributes("disabled")).toBeDefined();
  });

  it("leads a room on no floor back to the whole home, in the lens", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/shed?view=picture&lens=who_uses",
    );
    await flushPromises();

    const crumbs = wrapper.find("[data-xray-crumb]").findAll("li");
    expect(crumbs.map((crumb) => crumb.text())).toEqual([
      "<component.spook.config_panel.xray.whole_home>",
      "Shed",
    ]);
    expect(crumbs[0]!.find("a").attributes("href")).toBe(
      "/xray?view=picture&lens=who_uses",
    );
  });

  it("leads a room on a floor to that floor, in the lens", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, KITCHEN);
    await flushPromises();

    const crumbs = wrapper.find("[data-xray-crumb]").findAll("li");
    expect(crumbs[1]!.find("a").attributes("href")).toBe(
      "/xray/floor/down?view=picture&lens=who_uses",
    );
  });

  it("switches lens the way Rooms does, the picked device and all", async () => {
    const lensLinks = async (path: string) => {
      const { hass } = house();
      const { wrapper } = await mountPanel(hass, path);
      await flushPromises();
      return Object.fromEntries(
        wrapper
          .findAll("[data-xray-lenses] a")
          .filter((link) => link.attributes("href") !== undefined)
          .map((link) => [
            link.attributes("data-xray-lens")!,
            link.attributes("href")!,
          ]),
      ) as Record<string, string>;
    };

    const fromRooms = await lensLinks(
      "/xray/area/kitchen?view=picture&device=lamp",
    );
    const fromUses = await lensLinks(`${KITCHEN}&device=lamp`);
    // Every lens has a page for one room: each leads to the same room,
    // the device kept where the page picks one the same way.
    expect(Object.keys(fromUses)).toEqual(Object.keys(fromRooms));
    for (const [lens, href] of Object.entries(fromRooms)) {
      const asked = new URL(href, "http://x");
      const there = new URL(fromUses[lens]!, "http://x");
      expect(there.pathname).toBe(asked.pathname);
      expect(Object.fromEntries(there.searchParams)).toEqual(
        Object.fromEntries(asked.searchParams),
      );
    }
    expect(fromUses.rooms).toBe("/xray/area/kitchen?view=picture&device=lamp");
  });
});

describe("the words of a room", () => {
  // Found nowhere is a fact of what I can read: nothing hints at removing
  // or tidying up.
  it("never hints at removing what is found nowhere", () => {
    const strings = JSON.parse(
      readFileSync(
        join(
          import.meta.dirname,
          "../../../custom_components/spook/translations/en.json",
        ),
        "utf8",
      ),
    ) as { config_panel: { xray: { uses: { room: unknown } } } };
    const said = JSON.stringify(strings.config_panel.xray.uses.room);

    expect(said).not.toMatch(/remov|delet|clean|tidy|unused|get rid/i);
  });
});
