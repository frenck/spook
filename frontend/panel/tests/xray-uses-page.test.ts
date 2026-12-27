/** The What uses it lens of X-ray, on the page of the whole home. */
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";
import {
  expectCompactLegend,
  expectKeysFromTheFrame,
  expectPanEndsOverTheFrame,
  expectReadableWholeHome,
} from "./xray-frame-checks";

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
 * A kitchen with a lamp in five automations, a fridge on a dashboard and a
 * plug nothing names, and a hallway with a sensor in one automation.
 */
const home = () => {
  const fake = homeAssistant();
  const areas = [
    ["kitchen", "Kitchen", ["lamp", "fridge", "plug"]],
    ["hallway", "Hallway", ["sensor"]],
  ] as const;
  fake.state.xray = xrayOverview({
    areas: areas.map(([id, name, devices]) => ({
      id,
      name,
      floor: null,
      icon: null,
      outside: false,
      outside_from: null,
      devices: [...devices],
    })),
    devices: areas.flatMap(([, , devices]) => devices).map(device),
    counts: {
      floors: 0,
      areas: areas.length,
      devices: 4,
      things: 4,
      entities: 4,
      hubs: 0,
      no_room: 0,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });
  fake.state.xrayUsageCounts = {
    ...fake.state.xrayUsageCounts,
    things: {
      lamp: { direct: 5, through: 0, kinds: { automation: 5 } },
      fridge: { direct: 1, through: 0, kinds: { dashboard: 1 } },
      sensor: { direct: 1, through: 0, kinds: { automation: 1 } },
    },
    areas: {
      kitchen: {
        direct: 6,
        through: 0,
        kinds: { automation: 5, dashboard: 1 },
      },
      hallway: { direct: 1, through: 0, kinds: { automation: 1 } },
    },
    places: 7,
    kinds: { automation: 6, dashboard: 1 },
  };
  return fake;
};

const asks = (
  callWS: ReturnType<typeof homeAssistant>["callWS"],
  type: string,
) => callWS.mock.calls.filter(([message]) => message.type === type).length;

const tile = (
  wrapper: Awaited<ReturnType<typeof mountPanel>>["wrapper"],
  area: string,
) => wrapper.find(`[data-xray-uses-room=${area}]`);

describe("the What uses it lens", () => {
  it("is offered in the switch, after Rooms", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, "/xray?view=picture");

    const lens = wrapper.find("[data-xray-lens=who_uses]");
    expect(lens.attributes("href")).toContain("lens=who_uses");
  });

  it("draws its own icon from the bundle, not a Material Design one", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, "/xray?view=picture");

    expect(
      wrapper
        .find("[data-xray-lens=who_uses] [data-spook-icon]")
        .attributes("data-spook-icon"),
    ).toBe("uses");
  });

  it("asks for the counts only in its lens: Rooms pays nothing", async () => {
    const { hass, callWS, tickXray } = home();
    await mountPanel(hass, "/xray?view=picture");

    tickXray({ changed: ["usages"], areas: [] });
    await flushPromises();

    expect(asks(callWS, "spook/xray/usage_counts")).toBe(0);
  });

  it("asks again on a tick of usages, devices, entities, areas or floors, not on one of links", async () => {
    const { hass, callWS, tickXray } = home();
    await mountPanel(hass, "/xray?view=picture&lens=who_uses");
    expect(asks(callWS, "spook/xray/usage_counts")).toBe(1);

    tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/usage_counts")).toBe(1);

    tickXray({ changed: ["usages"], areas: [] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/usage_counts")).toBe(2);

    tickXray({ changed: ["devices"], areas: ["kitchen"] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/usage_counts")).toBe(3);

    // An area moved to another floor: other places reach it through one.
    tickXray({ changed: ["areas"], areas: ["kitchen"] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/usage_counts")).toBe(4);

    tickXray({ changed: ["floors"], areas: [] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/usage_counts")).toBe(5);

    // An entity moved to another device, room or label.
    tickXray({ changed: ["entities"], areas: ["kitchen"] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/usage_counts")).toBe(6);
  });

  it("marks each thing by how much it is used, a lot with its number", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    const things = tile(wrapper, "kitchen").findAll("[data-xray-uses-thing]");
    expect(things.map((thing) => thing.attributes("data-use"))).toEqual([
      "lots",
      "used",
      "nowhere",
    ]);
    // Only used by a lot says by how many: the lamp, in five automations.
    // A number on every used one, at 200 devices, hid the icons under them.
    expect(
      tile(wrapper, "kitchen")
        .findAll("[data-xray-uses-count]")
        .map((count) => count.text()),
    ).toEqual(["5"]);
  });

  it("marks a hub found only through what is behind it, on the whole home", async () => {
    const fake = home();
    fake.state.xrayUsageCounts = {
      ...fake.state.xrayUsageCounts,
      behind: { plug: { places: 2, kinds: { automation: 2 } } },
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=who_uses",
    );

    const things = tile(wrapper, "kitchen").findAll("[data-xray-uses-thing]");
    expect(things.map((thing) => thing.attributes("data-use"))).toEqual([
      "lots",
      "used",
      "behind",
    ]);
    // No number on it: only used by a lot carries one.
    expect(things[2]!.find("[data-xray-uses-count]").exists()).toBe(false);
    expect(things[2]!.attributes("title")).toContain(
      'xray.uses.side.behind_short {\\"count\\":2}',
    );
    expect(wrapper.find("[data-xray-legend-behind]").text()).toBe(
      '<component.spook.config_panel.xray.uses.legend.behind_count {"count":1}>',
    );
    // Found nowhere still, and of those this hub.
    const nowhere = wrapper.find("[data-xray-uses-nowhere]");
    expect(nowhere.text()).toContain(
      'xray.uses.side.nowhere_count {"count":1}',
    );
    expect(nowhere.find("[data-xray-uses-nowhere-behind]").text()).toBe(
      '<component.spook.config_panel.xray.uses.side.nowhere_behind {"count":1}>',
    );
  });

  it("says nothing of hubs on the whole home without one", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    expect(wrapper.find("[data-xray-legend-behind]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-uses-nowhere-behind]").exists()).toBe(
      false,
    );
  });

  it("says in its legend how many things are used and how many found nowhere", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    const legend = wrapper.find('ul[aria-label*="uses.legend.label"]');
    expect(legend.text()).toContain('xray.uses.legend.used_count {"count":3}>');
    expect(legend.text()).toContain(
      'xray.uses.legend.nowhere_count {"count":1}>',
    );
  });

  it("says when a thing is used by a lot as a rule after the counts, not a count", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    const legend = wrapper.find('ul[aria-label*="uses.legend.label"]');
    const items = legend.findAll("li");
    const rule = items[items.length - 1]!;
    expect(rule.attributes("data-xray-legend-rule")).toBeDefined();
    expect(rule.text()).toContain('xray.uses.legend.lots_rule {"count":4}>');
    // Never bold like the counts beside it.
    expect(rule.find("b").exists()).toBe(false);
  });

  it("keeps its legend small on a phone, with the names of the marks", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    const legend = wrapper.find('ul[aria-label*="uses.legend.label"]');
    expectCompactLegend(legend);
    expect(legend.findAll("[data-xray-legend-text]")).toHaveLength(1);
  });

  it("opens readable, with the legend and the zoom under the house, and no crumb", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    expectReadableWholeHome(wrapper, "[data-xray-uses-frame]");
    await expectKeysFromTheFrame(wrapper, "[data-xray-uses-frame]");
    await expectPanEndsOverTheFrame(wrapper, "[data-xray-uses-frame]");
  });

  it("says on hover which thing an icon is and what uses it: lights look alike", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    const lamp = tile(wrapper, "kitchen").find("[data-xray-uses-thing=lamp]");
    expect(lamp.attributes("title")).toContain('"device":"Lamp"');
    expect(lamp.attributes("title")).toContain("xray.uses.side.used_by");
  });

  it("leads the foot of a room with what uses something in it, in a neutral tone", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    const foot = tile(wrapper, "kitchen").find("[data-xray-uses-foot]");
    expect(foot.text()).toMatch(
      /^<component\.spook\.config_panel\.xray\.uses\.tile\.used_by /,
    );
    expect(foot.text()).toContain('xray.uses.tile.nowhere {"count":1}');
    // Found nowhere is never a warning.
    expect(foot.attributes("data-tone")).toBeUndefined();
  });

  it("names the things used the most beside the picture, each leading to its page", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    const most = wrapper.findAll("[data-xray-uses-most] a");
    expect(most).toHaveLength(3);
    expect(most[0]!.attributes("href")).toContain("/xray/device/lamp");
    expect(most[0]!.attributes("href")).toContain("lens=who_uses");
  });

  it("says what is found nowhere, and offers no way to remove it", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    const nowhere = wrapper.find("[data-xray-uses-nowhere]");
    expect(nowhere.text()).toContain(
      'xray.uses.side.nowhere_count {"count":1}',
    );
    expect(nowhere.text()).toContain('"names":"Plug"');
    expect(nowhere.findAll("a, button")).toHaveLength(0);
  });

  it("says what it could not read", async () => {
    const { hass, state } = home();
    state.xrayUsageCounts.not_read.disabled = { automation: 2, script: 0 };
    state.xrayUsageCounts.not_read.unsure = [
      {
        kind: "automation",
        id: "vacation",
        name: "Vacation lights",
        unsure: ["template"],
      },
    ];
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    expect(
      wrapper
        .findAll("[data-xray-uses-doubt]")
        .map((row) => row.attributes("data-xray-uses-doubt")),
    ).toEqual(["unsure", "disabled"]);
  });

  it("names a dashboard it could not read the way the sidebar does, not by its address", async () => {
    const { hass, state } = home();
    hass.panels = {
      "dashboard-wall": {
        component_name: "lovelace",
        icon: null,
        title: "Wall tablet",
        url_path: "dashboard-wall",
        require_admin: false,
        show_in_sidebar: true,
      },
    };
    state.xrayUsageCounts.not_read.dashboards_not_loaded = ["dashboard-wall"];
    state.xrayUsageCounts.not_read.unsure = [
      {
        kind: "dashboard",
        id: "dashboard-wall",
        name: "dashboard-wall",
        unsure: ["drawn_when_opened"],
      },
    ];
    state.xrayUsageCounts.not_read.dashboards_drawn_by_home_assistant = [
      "dashboard-gone",
    ];
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    const unsure = wrapper.find("[data-xray-uses-doubt=unsure]");
    expect(unsure.text()).toContain("Wall tablet");
    expect(unsure.text()).not.toContain("dashboard-wall");
    const broken = wrapper.find("[data-xray-uses-doubt=dashboards]");
    expect(broken.text()).toContain("Wall tablet");
    expect(broken.text()).not.toContain("dashboard-wall");
    // Without a panel to name it, its address is all there is.
    const drawn = wrapper.find("[data-xray-uses-doubt=drawn]");
    expect(drawn.text()).toContain('xray.uses.side.drawn {"count":1}');
    expect(drawn.text()).toContain("dashboard-gone");
  });

  it("draws a home without a single room: what is used can still be said", async () => {
    const fake = homeAssistant();
    fake.state.xray = xrayOverview({
      devices: [device("printer"), device("plug")],
      no_room: ["printer", "plug"],
      counts: {
        floors: 0,
        areas: 0,
        devices: 2,
        things: 2,
        entities: 2,
        hubs: 0,
        no_room: 2,
        services: 0,
        unavailable: 0,
        disabled: 0,
      },
    });
    fake.state.xrayUsageCounts = {
      ...fake.state.xrayUsageCounts,
      things: { printer: { direct: 1, through: 0, kinds: { script: 1 } } },
      places: 1,
      kinds: { script: 1 },
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=list&lens=who_uses",
    );

    expect(wrapper.find("[data-xray-empty]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-uses]").exists()).toBe(true);
    expect(wrapper.text()).toContain('xray.uses.tile.used_devices {"count":1}');
  });

  it("shows the rooms as a list too, the words first on a phone", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, "/xray?view=list&lens=who_uses");

    const rows = wrapper.findAll("[data-xray-uses-row]");
    expect(rows.map((row) => row.attributes("data-xray-uses-row"))).toEqual([
      "kitchen",
      "hallway",
    ]);
    expect(rows[0]!.find("a").attributes("href")).toContain("lens=who_uses");
    expect(wrapper.find("[data-xray-uses-side]").exists()).toBe(true);
  });

  it("tells a screen reader what uses each thing in the list, not only the room", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, "/xray?view=list&lens=who_uses");

    const said = wrapper.findAll(
      "[data-xray-uses-row=kitchen] [data-xray-uses-said]",
    );
    expect(
      said.map((thing) => thing.attributes("data-xray-uses-said")),
    ).toEqual(["lamp", "fridge", "plug"]);
    expect(said[0]!.text()).toContain('"device":"Lamp"');
    expect(said[0]!.text()).toContain("xray.uses.side.used_by");
    expect(said[2]!.text()).toContain("xray.uses.side.nowhere_short");
  });

  it("says when the counts could not be read, and tries again", async () => {
    const { hass, state, callWS } = home();
    state.refuseXrayUsageCounts = { code: "unknown_error", message: "Boom" };
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=who_uses",
    );

    expect(wrapper.find("[data-xray-uses]").exists()).toBe(false);
    // The way back to Rooms stays.
    expect(wrapper.find("[data-xray-lens=rooms]").exists()).toBe(true);

    state.refuseXrayUsageCounts = undefined;
    const retry = wrapper
      .findAll("button")
      .find((button) => button.text().includes("try_again"));
    await retry!.trigger("click");
    await flushPromises();

    expect(asks(callWS, "spook/xray/usage_counts")).toBe(2);
    expect(wrapper.find("[data-xray-uses]").exists()).toBe(true);
  });
});
