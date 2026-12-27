/** The lenses of X-ray, and the Connections lens on the page of the whole home. */
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RETRY_AFTER } from "../src/composables/rules";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";
import { hitsAt, pointsOf } from "./xray-hits-at";
import {
  expectKeysFromTheFrame,
  expectPanEndsOverTheFrame,
  expectReadableWholeHome,
} from "./xray-frame-checks";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});
enableAutoUnmount(afterEach);

const device = (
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

const link = (
  from: string,
  to: string,
  overrides: Partial<XrayRealLink> = {},
): XrayRealLink => ({
  from,
  to,
  from_node: from,
  to_node: to,
  protocol: "zigbee",
  source: "zha",
  entry_id: "zha-entry",
  uses: true,
  known_from: "route_table",
  strength: "strong",
  value: 200,
  unit: "lqi",
  heard_by: "to",
  measured: { at: "2026-12-05T10:00:00Z", exact: true },
  to_home: false,
  sleeps: false,
  route_for: null,
  ...overrides,
});

/** A kitchen: a coordinator, a plug behind it, a sensor that barely reaches the plug. */
const kitchen = () => {
  const fake = homeAssistant();
  fake.state.xray = xrayOverview({
    floors: [],
    areas: [
      {
        id: "kitchen",
        name: "Kitchen",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["coordinator", "plug", "sensor"],
      },
    ],
    devices: [
      device("coordinator", { name: "Coordinator", kind: "hub" }),
      device("plug", { name: "Kitchen plug" }),
      device("sensor", { name: "Sink sensor" }),
    ],
    counts: {
      floors: 0,
      areas: 1,
      devices: 3,
      things: 3,
      entities: 3,
      hubs: 1,
      no_room: 0,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });
  fake.state.xrayLinks = {
    links: [
      link("plug", "coordinator", { to_home: true }),
      link("sensor", "plug", { strength: "weak", known_from: "child" }),
    ],
    signals: [],
    sources: [
      {
        protocol: "zigbee",
        integration: "zha",
        entry_id: "zha-entry",
        title: "Zigbee",
        problem: null,
        listen_only: [],
      },
    ],
  };
  return fake;
};

const asks = (
  callWS: ReturnType<typeof homeAssistant>["callWS"],
  type: string,
) => callWS.mock.calls.filter(([message]) => message.type === type).length;

describe("the lenses of X-ray", () => {
  it("offers the lenses that are built, Rooms first", async () => {
    const { hass } = kitchen();
    const { wrapper } = await mountPanel(hass, "/xray?view=picture");

    const lenses = wrapper.findAll("[data-xray-lens]");
    expect(lenses.map((lens) => lens.attributes("data-xray-lens"))).toEqual([
      "rooms",
      "who_uses",
      "problems",
      "connections",
      "energy",
    ]);
    expect(lenses[0]!.attributes("aria-current")).toBe("page");
  });

  it("keeps the view when the lens changes, and Rooms needs no lens in the address", async () => {
    const { hass } = kitchen();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=list&lens=connections",
    );

    const rooms = wrapper.find("[data-xray-lens=rooms]");
    const connections = wrapper.find("[data-xray-lens=connections]");
    expect(connections.attributes("aria-current")).toBe("page");
    expect(connections.attributes("href")).toContain("lens=connections");
    expect(connections.attributes("href")).toContain("view=list");
    expect(rooms.attributes("href")).not.toContain("lens=");
    expect(rooms.attributes("href")).toContain("view=list");

    await rooms.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({ view: "list" });
  });

  it("keeps the lens when the view changes", async () => {
    const { hass } = kitchen();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    const list = wrapper.find("[data-xray-view=list]");
    expect(list.attributes("href")).toContain("lens=connections");
  });

  it("reads a lens it does not know as Rooms", async () => {
    const { hass, callWS } = kitchen();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=haunted",
    );

    expect(
      wrapper.find("[data-xray-lens=rooms]").attributes("aria-current"),
    ).toBe("page");
    expect(asks(callWS, "spook/xray/connections")).toBe(0);
  });
});

describe("Rooms pays nothing for Connections", () => {
  it("never asks for the connections, not even on a tick of the links", async () => {
    const { hass, callWS, tickXray } = kitchen();
    await mountPanel(hass, "/xray?view=picture");

    tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    tickXray({ changed: ["links"], areas: ["kitchen"] });
    await flushPromises();

    expect(asks(callWS, "spook/xray/connections")).toBe(0);
  });

  it("lets go of the connections once the lens goes back to Rooms", async () => {
    const { hass, callWS, tickXray } = kitchen();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );
    expect(asks(callWS, "spook/xray/connections")).toBe(1);

    await wrapper.find("[data-xray-lens=rooms]").trigger("click");
    await flushPromises();
    tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    expect(asks(callWS, "spook/xray/connections")).toBe(1);
  });
});

describe("the Connections lens on the whole home", () => {
  it("asks again on a tick of the links, also one that names no area", async () => {
    const { hass, callWS, tickXray } = kitchen();
    await mountPanel(hass, "/xray?view=picture&lens=connections");
    expect(asks(callWS, "spook/xray/connections")).toBe(1);

    // A network that loaded or went ticks without an area.
    tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/connections")).toBe(2);

    // A state changes nothing of how devices connect.
    tickXray({ changed: ["states"], areas: ["kitchen"] });
    await flushPromises();
    expect(asks(callWS, "spook/xray/connections")).toBe(2);
  });

  it("moves a device and its line with the home, and asks again", async () => {
    const fake = kitchen();
    fake.state.xray.areas.push({
      id: "hallway",
      name: "Hallway",
      floor: null,
      icon: null,
      outside: false,
      outside_from: null,
      devices: [],
    });
    fake.state.xray.counts.areas = 2;
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const plug = () =>
      wrapper.find("[data-xray-icon=plug]").attributes("style");
    const line = () =>
      wrapper.find("[data-xray-lines] path.xray-backbone").attributes("d");
    const [before, lineBefore] = [plug(), line()];

    // The plug moves to the hallway: a tick of the areas asks again, as a
    // room is part of what the backend answers.
    const [kitchenArea, hallway] = fake.state.xray.areas;
    kitchenArea!.devices = ["coordinator", "sensor"];
    hallway!.devices = ["plug"];
    fake.tickXray({ changed: ["areas"], areas: ["kitchen", "hallway"] });
    await flushPromises();

    expect(asks(fake.callWS, "spook/xray/connections")).toBe(2);
    expect(plug()).not.toBe(before);
    expect(line()).not.toBe(lineBefore);
  });

  it("draws an icon per device and every line over the house", async () => {
    const { hass } = kitchen();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    expect(wrapper.findAll("[data-xray-icon]")).toHaveLength(3);
    expect(wrapper.find("[data-xray-icon][data-passes-on]").exists()).toBe(
      true,
    );
    // The plug's hop of the backbone, with its halo, and the sensor's own.
    expect(
      wrapper.findAll("[data-xray-lines] path.xray-backbone"),
    ).toHaveLength(2);
    expect(
      wrapper.findAll("[data-xray-lines] path.xray-backbone-halo"),
    ).toHaveLength(1);
    expect(
      wrapper
        .find("[data-xray-stroke][data-from=sensor] path.xray-backbone")
        .attributes("data-strength"),
    ).toBe("weak");
    expect(wrapper.find("[data-xray-connections-side]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-network=zigbee]").exists()).toBe(true);
  });

  it("gives a border router without a device a place, and the line to it an end", async () => {
    const fake = kitchen();
    const thread = {
      protocol: "thread",
      source: "matter",
      entry_id: "matter-entry",
      known_from: "hearing",
    } as const;
    fake.state.xrayLinks = {
      ...fake.state.xrayLinks!,
      links: [
        link("plug", "", {
          ...thread,
          to: null,
          to_node: "br-1",
          to_name: "Kitchen border router",
          to_home: true,
        }),
        link("sensor", "plug", { ...thread, known_from: "child" }),
      ],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );

    const nodes = wrapper.find("[data-xray-nodes]");
    expect(nodes.text()).toContain("Kitchen border router");
    expect(nodes.text()).toContain("connections.nodes.title>");
    expect(nodes.text()).toContain("connections.nodes.home");
    // The plug to the border router, and the sensor to the plug.
    expect(
      wrapper.findAll("[data-xray-lines] path.xray-backbone"),
    ).toHaveLength(2);
  });

  it("shows one network on its own, and all again", async () => {
    const { hass } = kitchen();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    // In the address, so a link or a reload shows the same.
    const zigbee = wrapper.find("[data-xray-only=zigbee]");
    await zigbee.trigger("click");
    await flushPromises();
    expect(zigbee.attributes("aria-pressed")).toBe("true");
    expect(router.currentRoute.value.query.network).toBe("zigbee");
    await zigbee.trigger("click");
    await flushPromises();
    expect(zigbee.attributes("aria-pressed")).toBe("false");
    expect(router.currentRoute.value.query).toEqual({
      view: "picture",
      lens: "connections",
    });
  });

  it("shows a network's weak links on their own, from the side", async () => {
    const { hass } = kitchen();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    // A real button, named for what it does.
    const weak = wrapper.find("[data-xray-show-weak=zigbee]");
    expect(weak.element.tagName).toBe("BUTTON");
    const name = weak.attributes("aria-label")!;
    expect(name).toContain("xray.connections.side.show_weak");
    expect(name).toContain('"count":1');
    expect(name).toContain("protocols.zigbee");
    (weak.element as HTMLElement).focus();
    await weak.trigger("click");
    await flushPromises();

    // The network picked, the same chip as by hand, and in the address.
    expect(router.currentRoute.value.query).toEqual({
      view: "picture",
      lens: "connections",
      network: "zigbee",
      weak: "1",
    });
    expect(
      wrapper.find("[data-xray-only=zigbee]").attributes("aria-pressed"),
    ).toBe("true");

    // The side lists them, each a way to its device, in this lens.
    const side = wrapper.find("[data-xray-weak-of=zigbee]");
    const row = side.find("[data-xray-weak-row=sensor] a");
    expect(row.text()).toContain("xray.connections.weak_row.link");
    expect(row.text()).toContain("xray.connections.weak_row.in_area");
    expect(row.attributes("href")).toBe(
      "/xray/device/sensor?view=picture&lens=connections",
    );
    // The button pressed went: the focus is on the way back, not lost.
    const back = wrapper.find("[data-xray-all-networks]");
    expect(document.activeElement).toBe(back.element);

    // Back to all networks: the address is clean, the focus where it was.
    await back.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({
      view: "picture",
      lens: "connections",
    });
    expect(wrapper.find("[data-xray-weak-of]").exists()).toBe(false);
    expect(document.activeElement).toBe(
      wrapper.find("[data-xray-show-weak=zigbee]").element,
    );
  });

  it("goes back to what was shown before on the browser's Back, after the weak links", async () => {
    const { hass } = kitchen();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    await wrapper.find("[data-xray-show-weak=zigbee]").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.weak).toBe("1");
    (
      wrapper.find("[data-xray-weak-row=sensor] a").element as HTMLElement
    ).focus();

    // Not out of X-ray: back to all networks, where the person came from.
    router.back();
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/xray");
    expect(router.currentRoute.value.query).toEqual({
      view: "picture",
      lens: "connections",
    });
    expect(wrapper.find("[data-xray-weak-of]").exists()).toBe(false);
    // The row went with the weak links: their network's button has it.
    expect(document.activeElement).toBe(
      wrapper.find("[data-xray-show-weak=zigbee]").element,
    );
  });

  it("keeps the view in the address of the weak links, for a link opened elsewhere", async () => {
    const { hass } = kitchen();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?lens=connections",
    );
    expect(router.currentRoute.value.query.view).toBeUndefined();

    await wrapper.find("[data-xray-show-weak=zigbee]").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query).toMatchObject({
      view: "picture",
      network: "zigbee",
      weak: "1",
    });
  });

  it("leaves the weak links on Escape", async () => {
    const { hass } = kitchen();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );

    // A link to them shows them.
    expect(wrapper.find("[data-xray-weak-of=zigbee]").exists()).toBe(true);
    (wrapper.find("[data-xray-all-networks]").element as HTMLElement).focus();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({
      view: "picture",
      lens: "connections",
    });
    expect(wrapper.find("[data-xray-weak-of]").exists()).toBe(false);
    expect(
      wrapper.find("[data-xray-only=zigbee]").attributes("aria-pressed"),
    ).toBe("false");
    expect(document.activeElement).toBe(
      wrapper.find("[data-xray-show-weak=zigbee]").element,
    );
  });

  it("switches to the network whose weak links are asked for", async () => {
    const fake = kitchen();
    fake.state.xray.areas[0]!.devices.push("controller", "lock");
    fake.state.xray.devices.push(
      device("controller", {
        name: "Z-Wave stick",
        kind: "hub",
        integration: "zwave_js",
      }),
      device("lock", { name: "Back door", integration: "zwave_js" }),
    );
    fake.state.xrayLinks.links.push(
      link("lock", "controller", {
        protocol: "zwave",
        source: "zwave_js",
        entry_id: "zwave-entry",
        to_home: true,
      }),
    );
    fake.state.xrayLinks.sources.push({
      protocol: "zwave",
      integration: "zwave_js",
      entry_id: "zwave-entry",
      title: "Z-Wave JS",
      problem: null,
      listen_only: [],
    });
    const { wrapper, router } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections&network=zwave",
    );

    await wrapper.find("[data-xray-show-weak=zigbee]").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.network).toBe("zigbee");
    expect(router.currentRoute.value.query.weak).toBe("1");
    expect(
      wrapper.find("[data-xray-only=zwave]").attributes("aria-pressed"),
    ).toBe("false");
  });

  it("counts a reading at the floor and a message that did not get there alike, on the side and in the picture", async () => {
    // Weak by either `none`: a Zigbee child heard at an LQI near 0, and a
    // Z-Wave lock whose last message was tried and did not get through.
    const fake = kitchen();
    fake.state.xray.areas[0]!.devices.push("controller", "lock");
    fake.state.xray.devices.push(
      device("controller", {
        name: "Z-Wave stick",
        kind: "hub",
        integration: "zwave_js",
      }),
      device("lock", {
        name: "Back door",
        integration: "zwave_js",
        hub: "controller",
      }),
    );
    fake.state.xrayLinks.links[1] = link("sensor", "plug", {
      strength: "none",
      value: 3,
      known_from: "child",
    });
    fake.state.xrayLinks.links.push(
      link("lock", "controller", {
        protocol: "zwave",
        source: "zwave_js",
        entry_id: "zwave-entry",
        uses: false,
        known_from: "tried",
        strength: "none",
        value: null,
        unit: null,
        heard_by: null,
        route_for: "lock",
        to_home: true,
      }),
    );
    fake.state.xrayLinks.sources.push({
      protocol: "zwave",
      integration: "zwave_js",
      entry_id: "zwave-entry",
      title: "Z-Wave JS",
      problem: null,
      listen_only: [],
    });

    // The side counts each network's weak devices; picked, its weak links
    // are listed and drawn forward. All three the same.
    const { wrapper: side } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const countOf = (network: string) =>
      Number(
        /side\.weak.*?"count":(\d+)/u.exec(
          side.find(`[data-xray-network=${network}]`).text(),
        )?.[1],
      );
    const counts = { zigbee: countOf("zigbee"), zwave: countOf("zwave") };
    side.unmount();

    for (const network of ["zigbee", "zwave"] as const) {
      const { wrapper } = await mountPanel(
        fake.hass,
        `/xray?view=picture&lens=connections&network=${network}&weak=1`,
      );
      const counted = counts[network];
      const rows = wrapper.findAll("[data-xray-weak-row]");
      const drawn = wrapper
        .findAll("[data-xray-lines] [data-xray-stroke][data-xray-line]")
        .filter(
          (stroke) =>
            stroke.attributes("data-way") === network &&
            stroke.attributes("data-stepped-back") === undefined &&
            stroke.attributes("data-weak-rest") === undefined,
        );

      expect(counted, network).toBe(1);
      expect(rows, network).toHaveLength(counted);
      expect(drawn, network).toHaveLength(counted);
      wrapper.unmount();
    }
  });

  it("says a bridge's word from before Home Assistant lost it as that, not as now", async () => {
    // A Hue Bridge says it reaches two bulbs: one now, one the last it
    // said before its stream dropped, since nobody knows when.
    const fake = kitchen();
    fake.state.xray.areas[0]!.devices.push("bridge", "bulb_now", "bulb_before");
    fake.state.xray.devices.push(
      device("bridge", { name: "Hue Bridge", kind: "hub", integration: "hue" }),
      device("bulb_now", { name: "Lamp", integration: "hue", hub: "bridge" }),
      device("bulb_before", {
        name: "Spot",
        integration: "hue",
        hub: "bridge",
      }),
    );
    const word = (bulb: string, at: string | null) => ({
      device: bulb,
      node: `mac-${bulb}`,
      protocol: "zigbee",
      source: "hue",
      entry_id: "hue-entry",
      strength: null,
      value: null,
      unit: null,
      rssi: null,
      measured: { at, exact: at !== null },
      status: "reached" as const,
    });
    fake.state.xrayLinks.signals.push(
      word("bulb_now", "2026-12-05T10:00:00Z"),
      word("bulb_before", null),
    );
    fake.state.xrayLinks.sources.push({
      protocol: "zigbee",
      integration: "hue",
      entry_id: "hue-entry",
      title: "Hue Bridge",
      problem: null,
      listen_only: [],
    });
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const factsOf = async (bulb: string) => {
      const hit = wrapper
        .findAll("[data-xray-hits] [data-xray-line-hit]")
        .find(
          (each) =>
            each.attributes("data-xray-line-hit") ===
            JSON.stringify(["zigbee", "through_hub", bulb, "bridge"]),
        )!;
      await hit.trigger("keydown", { key: "Enter" });
      const facts = wrapper.find("[data-xray-line-card-facts]").text();
      await hit.trigger("keydown", { key: "Enter" });
      return facts;
    };

    // Their lines to the bridge say what it says: no note of it.
    expect(
      wrapper.find("[data-xray-unseen='reach_only:hue-entry']").exists(),
    ).toBe(false);

    const before = await factsOf("bulb_before");
    expect(before).toContain("xray.connections.line.reached");
    expect(before).toContain("xray.focus.route.reach_last");
    const now = await factsOf("bulb_now");
    expect(now).toContain("xray.connections.line.reached");
    expect(now).not.toContain("xray.focus.route.reach_last");
  });

  it("says None weak in words, with nothing to press", async () => {
    const fake = kitchen();
    fake.state.xrayLinks.links[1]!.strength = "strong";
    const { wrapper, router } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );

    const row = wrapper.find("[data-xray-network=zigbee]");
    expect(row.text()).toContain("xray.connections.side.none_weak");
    expect(row.find("button").exists()).toBe(false);
    // Nothing weak to show: the network alone, as a link to it says.
    expect(wrapper.find("[data-xray-weak-of]").exists()).toBe(false);
    expect(router.currentRoute.value.query.network).toBe("zigbee");
  });

  it("keeps the focus on the side when the weak links it showed are gone", async () => {
    const fake = kitchen();
    const { wrapper, router } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );
    const back = wrapper.find("[data-xray-all-networks]");
    (back.element as HTMLElement).focus();

    // The last weak link turns strong: no weak links, and no button for
    // them to go back to.
    fake.state.xrayLinks.links[1]!.strength = "strong";
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    expect(wrapper.find("[data-xray-weak-of]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-show-weak]").exists()).toBe(false);
    expect(router.currentRoute.value.query.weak).toBe("1");
    expect(document.activeElement).toBe(
      wrapper.find("[data-xray-side-title]").element,
    );
  });

  it("gives the focus to the next weak link when the focused one turns strong", async () => {
    const fake = kitchen();
    fake.state.xrayLinks.links[0]!.strength = "weak";
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );
    expect(wrapper.findAll("[data-xray-weak-row]")).toHaveLength(2);
    const sink = wrapper.find('[data-xray-weak-row="sensor"] a');
    (sink.element as HTMLElement).focus();

    fake.state.xrayLinks.links[1]!.strength = "strong";
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    expect(wrapper.findAll("[data-xray-weak-row]")).toHaveLength(1);
    expect(document.activeElement).toBe(
      wrapper.find('[data-xray-weak-row="plug"] a').element,
    );
  });

  it("leaves the focus alone when a weak link turns strong that did not have it", async () => {
    const fake = kitchen();
    fake.state.xrayLinks.links[0]!.strength = "weak";
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    fake.state.xrayLinks.links[1]!.strength = "strong";
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    expect(wrapper.findAll("[data-xray-weak-row]")).toHaveLength(1);
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves the focus on the page when the last weak link turns strong", async () => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );
    expect(wrapper.find("[data-xray-weak-of]").exists()).toBe(true);
    (document.activeElement as HTMLElement | null)?.blur();

    fake.state.xrayLinks.links[1]!.strength = "strong";
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    expect(wrapper.find("[data-xray-weak-of]").exists()).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it("gives the side's title the focus when the weak ones button it had goes", async () => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const button = wrapper.find('[data-xray-show-weak="zigbee"]');
    (button.element as HTMLElement).focus();

    fake.state.xrayLinks.links[1]!.strength = "strong";
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    expect(wrapper.find("[data-xray-show-weak]").exists()).toBe(false);
    expect(document.activeElement).toBe(
      wrapper.find("[data-xray-side-title]").element,
    );
  });

  it("gives the side's title the focus when the last weak link, focused, turns strong", async () => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );
    (
      wrapper.find("[data-xray-weak-row=sensor] a").element as HTMLElement
    ).focus();

    fake.state.xrayLinks.links[1]!.strength = "strong";
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    // No row, no way back, no button for weak ones: the title holds it.
    expect(wrapper.find("[data-xray-weak-of]").exists()).toBe(false);
    expect(document.activeElement).toBe(
      wrapper.find("[data-xray-side-title]").element,
    );
  });

  it("leaves a focus outside the side where it is when the side changes", async () => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );
    const chip = wrapper.find("[data-xray-only=zigbee]");
    (chip.element as HTMLElement).focus();

    fake.state.xrayLinks.links[1]!.strength = "strong";
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    expect(wrapper.find("[data-xray-weak-of]").exists()).toBe(false);
    expect(document.activeElement).toBe(chip.element);
  });

  it("has no button for weak ones whose weak links run over another network", async () => {
    // The plug is drawn on Bluetooth, its twin's way home, and its only
    // weak way in is the one Z-Wave last tried.
    const fake = kitchen();
    fake.state.xray.areas[0]!.devices.push("plug-bluetooth");
    fake.state.xray.devices.push(
      device("plug-bluetooth", { integration: "bluetooth", twin_of: "plug" }),
    );
    fake.state.xrayLinks.links = [
      link("plug-bluetooth", "coordinator", {
        protocol: "bluetooth",
        to_home: true,
      }),
      link("plug", "sensor", {
        protocol: "zwave",
        entry_id: "zwave-entry",
        known_from: "tried",
        uses: false,
        strength: null,
      }),
    ];
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections&network=bluetooth&weak=1",
    );

    // The count stays, in words: nothing behind it to list.
    const row = wrapper.find("[data-xray-network=bluetooth]");
    expect(row.text()).toContain('xray.connections.side.weak {"count":1}');
    expect(row.find("button").exists()).toBe(false);
    expect(wrapper.find("[data-xray-show-weak=bluetooth]").exists()).toBe(
      false,
    );
    // A link to them shows the network alone, never an empty list.
    expect(wrapper.find("[data-xray-weak-of]").exists()).toBe(false);
    expect(
      wrapper.find("[data-xray-only=bluetooth]").attributes("aria-pressed"),
    ).toBe("true");
  });

  it("has no network without a device, and still says what it could not read", async () => {
    const fake = kitchen();
    fake.state.xrayLinks.sources.push({
      protocol: "bluetooth",
      integration: "bluetooth",
      entry_id: "bluetooth-entry",
      title: "Bluetooth",
      problem: "not_loaded",
      listen_only: [],
    });
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );

    expect(wrapper.find("[data-xray-only=bluetooth]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-network=bluetooth]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-connections-side]").text()).toContain(
      '"networks":1',
    );
    expect(
      wrapper.find("[data-xray-unseen='problem:bluetooth-entry']").exists(),
    ).toBe(true);
  });

  it("shows all again when the last device of the network picked goes", async () => {
    const fake = kitchen();
    fake.state.xray.areas[0]!.devices.push("controller", "lock");
    fake.state.xray.devices.push(
      device("controller", {
        name: "Z-Wave stick",
        kind: "hub",
        integration: "zwave_js",
      }),
      device("lock", { name: "Back door", integration: "zwave_js" }),
    );
    fake.state.xrayLinks.links.push(
      link("lock", "controller", {
        protocol: "zwave",
        source: "zwave_js",
        entry_id: "zwave-entry",
        to_home: true,
      }),
    );
    fake.state.xrayLinks.sources.push({
      protocol: "zwave",
      integration: "zwave_js",
      entry_id: "zwave-entry",
      title: "Z-Wave JS",
      problem: null,
      listen_only: [],
    });
    const { wrapper, router } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections&network=zwave",
    );
    const zwave = wrapper.find("[data-xray-only=zwave]");
    expect(zwave.attributes("aria-pressed")).toBe("true");
    (zwave.element as HTMLElement).focus();

    // The lock and its stick leave; the source stays, with nothing on it.
    fake.state.xray.areas[0]!.devices = ["coordinator", "plug", "sensor"];
    fake.state.xray.devices = fake.state.xray.devices.filter(
      (each) => each.integration !== "zwave_js",
    );
    fake.state.xrayLinks.links = fake.state.xrayLinks.links.filter(
      (each) => each.protocol !== "zwave",
    );
    fake.tickXray({ changed: ["links", "devices"], areas: [] });
    await flushPromises();

    expect(wrapper.find("[data-xray-only=zwave]").exists()).toBe(false);
    expect(router.currentRoute.value.query).toEqual({
      view: "picture",
      lens: "connections",
    });
    // All again, and it holds the focus the chip took along.
    const all = wrapper.find("[data-xray-only] button");
    expect(all.attributes("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(all.element);
  });

  it("leaves a focus outside the chips where it is when a chip goes", async () => {
    const fake = kitchen();
    fake.state.xray.areas[0]!.devices.push("controller", "lock");
    fake.state.xray.devices.push(
      device("controller", {
        name: "Z-Wave stick",
        kind: "hub",
        integration: "zwave_js",
      }),
      device("lock", { name: "Back door", integration: "zwave_js" }),
    );
    fake.state.xrayLinks.links.push(
      link("lock", "controller", {
        protocol: "zwave",
        source: "zwave_js",
        entry_id: "zwave-entry",
        to_home: true,
      }),
    );
    fake.state.xrayLinks.sources.push({
      protocol: "zwave",
      integration: "zwave_js",
      entry_id: "zwave-entry",
      title: "Z-Wave JS",
      problem: null,
      listen_only: [],
    });
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections&network=zwave",
    );
    const title = wrapper.find("[data-xray-side-title]");
    (title.element as HTMLElement).focus();

    // The lock and its stick leave; the source stays, with nothing on it.
    fake.state.xray.areas[0]!.devices = ["coordinator", "plug", "sensor"];
    fake.state.xray.devices = fake.state.xray.devices.filter(
      (each) => each.integration !== "zwave_js",
    );
    fake.state.xrayLinks.links = fake.state.xrayLinks.links.filter(
      (each) => each.protocol !== "zwave",
    );
    fake.tickXray({ changed: ["links", "devices"], areas: [] });
    await flushPromises();

    expect(wrapper.find("[data-xray-only=zwave]").exists()).toBe(false);
    expect(document.activeElement).toBe(title.element);
  });

  it("lists the weak links, each a way to the device and back to the lens", async () => {
    const { hass } = kitchen();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=list&lens=connections",
    );

    const row = wrapper.find("[data-xray-weak-row=sensor] a");
    expect(row.text()).toContain("xray.connections.weak_row.link");
    expect(row.attributes("href")).toBe(
      "/xray/device/sensor?view=list&lens=connections",
    );
    await router.push(row.attributes("href")!);
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/xray/device/sensor");

    router.back();
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({
      view: "list",
      lens: "connections",
    });
  });

  it("says which network could not be read, and why", async () => {
    const fake = kitchen();
    fake.state.xrayLinks.sources.push({
      protocol: "zwave",
      integration: "zwave_js",
      entry_id: "zwave-entry",
      title: "Z-Wave JS",
      problem: "not_loaded",
      listen_only: [],
    });
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );

    const unseen = wrapper.find("[data-xray-unseen='problem:zwave-entry']");
    expect(unseen.text()).toContain("xray.connections.side.not_read");
    expect(unseen.text()).toContain("xray.links.problems.not_loaded");
  });

  it("never says a network gives only signals when it gave nothing", async () => {
    const fake = kitchen();
    fake.state.xray.areas[0]!.devices.push("lock");
    fake.state.xray.devices.push(
      device("lock", { name: "Back door", integration: "zwave_js" }),
    );
    fake.state.xrayLinks.sources.push({
      protocol: "zwave",
      integration: "zwave_js",
      entry_id: "zwave-entry",
      title: "Z-Wave JS",
      problem: "not_loaded",
      listen_only: [],
    });
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );

    expect(
      wrapper.find("[data-xray-unseen='problem:zwave-entry']").exists(),
    ).toBe(true);
    expect(wrapper.find("[data-xray-unseen='no_routes:zwave']").exists()).toBe(
      false,
    );
  });

  it("never takes a bridge's word for how well, next to a network it could not read", async () => {
    const fake = kitchen();
    fake.state.xray.areas[0]!.devices.push("bulb");
    fake.state.xray.devices.push(
      device("bulb", { name: "Bulb", integration: "hue" }),
    );
    // Zigbee Home Automation is not loaded: no links, no readings. The Hue
    // Bridge only says it reaches its bulb.
    fake.state.xrayLinks = {
      links: [],
      signals: [
        {
          device: "bulb",
          node: "mac-bulb",
          protocol: "zigbee",
          source: "hue",
          entry_id: "hue-entry",
          strength: null,
          value: null,
          unit: null,
          rssi: null,
          measured: { at: "2026-12-05T10:00:00Z", exact: true },
          status: "reached",
        },
      ],
      sources: [
        {
          protocol: "zigbee",
          integration: "zha",
          entry_id: "zha-entry",
          title: "Zigbee",
          problem: "not_loaded",
          listen_only: [],
        },
        {
          protocol: "zigbee",
          integration: "hue",
          entry_id: "hue-entry",
          title: "Hue Bridge",
          problem: null,
          listen_only: [],
        },
      ],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );

    // Its hub is no device here, so no line to it says what the bridge
    // says: the note does. Never one that it says how well.
    expect(
      wrapper.find("[data-xray-unseen='reach_only:hue-entry']").exists(),
    ).toBe(true);
    expect(wrapper.find("[data-xray-unseen='no_routes:zigbee']").exists()).toBe(
      false,
    );
  });

  it("gives io-homecontrol its row and its lines, and says RTS only listens", async () => {
    const fake = kitchen();
    fake.state.xray.areas[0]!.devices.push("tahoma", "blinds", "shutter");
    fake.state.xray.devices.push(
      device("tahoma", {
        name: "TaHoma Switch",
        kind: "hub",
        integration: "overkiz",
      }),
      device("blinds", {
        name: "Blinds",
        integration: "overkiz",
        hub: "tahoma",
      }),
      device("shutter", {
        name: "Shutter",
        integration: "overkiz",
        hub: "tahoma",
      }),
    );
    fake.state.xrayLinks.signals.push({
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
    });
    fake.state.xrayLinks.sources.push({
      protocol: "io_homecontrol",
      integration: "overkiz",
      entry_id: "overkiz-entry",
      title: "TaHoma",
      problem: null,
      listen_only: ["shutter"],
    });
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );

    expect(
      wrapper.find("[data-xray-network='io_homecontrol']").text(),
    ).toContain("xray.connections.protocols.io_homecontrol");
    // Its line to the box says it: no note that it has none.
    expect(
      wrapper
        .find("[data-xray-lines] [data-xray-line][data-from='blinds']")
        .exists(),
    ).toBe(true);
    expect(
      wrapper.find("[data-xray-unseen='no_routes:io_homecontrol']").exists(),
    ).toBe(false);
    const listening = wrapper.find("[data-xray-unseen='listen_only']");
    expect(listening.text()).toContain("xray.connections.side.listen_only");
    expect(listening.text()).toContain(
      "xray.connections.side.listen_only_text",
    );
    // How RTS works is no problem: nothing of it in the weak list.
    expect(wrapper.text()).not.toContain("Shutter");
  });

  it.each(["picture", "list"])(
    "keeps no card for a box whose devices it hears, in the %s",
    async (view) => {
      const fake = kitchen();
      fake.state.xray.areas[0]!.devices.push("tahoma", "blinds", "shutter");
      fake.state.xray.devices.push(
        device("tahoma", {
          name: "TaHoma Switch",
          kind: "hub",
          integration: "overkiz",
        }),
        device("blinds", { integration: "overkiz", hub: "tahoma" }),
        device("shutter", { integration: "overkiz", hub: "tahoma" }),
      );
      fake.state.xrayLinks.signals.push({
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
      });
      fake.state.xrayLinks.sources.push({
        protocol: "io_homecontrol",
        integration: "overkiz",
        entry_id: "overkiz-entry",
        title: "TaHoma",
        problem: null,
        listen_only: ["shutter"],
      });
      const { wrapper } = await mountPanel(
        fake.hass,
        `/xray?view=${view}&lens=connections`,
      );

      // The io device is heard, the RTS one has its own card: nothing of the
      // box is hidden.
      expect(wrapper.find("[data-xray-unseen='listen_only']").exists()).toBe(
        true,
      );
      expect(wrapper.find("[data-xray-unseen='hub:tahoma']").exists()).toBe(
        false,
      );
    },
  );

  it("says so when nothing talks over a network it reads", async () => {
    const fake = kitchen();
    fake.state.xrayLinks = { links: [], signals: [], sources: [] };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );

    expect(wrapper.find("[data-xray-connections-empty]").exists()).toBe(true);
    expect(wrapper.text()).toContain("xray.connections.empty.title");
    // The lenses stay, to go back.
    expect(wrapper.find("[data-xray-lens=rooms]").exists()).toBe(true);
  });

  it("says did not get there only for a try, and too weak for a reading", async () => {
    const fake = kitchen();
    fake.state.xrayLinks.links = [
      link("plug", "coordinator", { to_home: true }),
      // A reading of none: too weak, still heard.
      link("sensor", "plug", { strength: "none", known_from: "child" }),
      // A message tried over the plug, that did not get there.
      link("coordinator", "plug", {
        uses: false,
        known_from: "tried",
        strength: "none",
      }),
    ];
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=list&lens=connections",
    );

    expect(wrapper.find("[data-xray-weak-row=sensor]").text()).toContain(
      "strength.too_weak",
    );
    expect(wrapper.find("[data-xray-weak-row=coordinator]").text()).toContain(
      "strength.none",
    );
  });

  it("shows the home as on its way until the answer is in", async () => {
    const fake = kitchen();
    const answer = fake.callWS.getMockImplementation()!;
    let release = () => {};
    fake.callWS.mockImplementation(async (message) => {
      if (message.type === "spook/xray/connections") {
        await new Promise<void>((resolve) => (release = resolve));
      }
      return answer(message);
    });
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );

    expect(wrapper.find("[data-xray-loading]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-icon]").exists()).toBe(false);
    release();
    await flushPromises();

    expect(wrapper.find("[data-xray-loading]").exists()).toBe(false);
    expect(wrapper.findAll("[data-xray-icon]")).toHaveLength(3);
  });

  it("says why when the connections could not be read, and tries again on request", async () => {
    const fake = kitchen();
    fake.state.refuseXrayConnections = {
      code: "unknown_error",
      message: "Boom",
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );

    expect(wrapper.find("[data-xray-connections]").exists()).toBe(false);
    expect(wrapper.text()).toContain("xray.problems");
    // Rooms needs no connections: the way there stays.
    expect(wrapper.find("[data-xray-lens=rooms]").exists()).toBe(true);
  });

  it("says Spook is not loaded, not loading forever, and draws once it is back", async () => {
    // Like Spook unloading while a network is read: the backend says so.
    vi.useFakeTimers();
    const fake = kitchen();
    fake.state.refuseXrayConnections = {
      code: "not_loaded",
      message: "Spook is not loaded right now.",
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );

    expect(wrapper.find("[data-xray-loading]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-problem]").text()).toContain(
      "xray.problems.not_loaded",
    );
    // Spook on his way back gets no button: the page tries again by itself.
    expect(wrapper.find("[data-xray-retry]").exists()).toBe(false);

    fake.state.refuseXrayConnections = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(wrapper.find("[data-xray-problem]").exists()).toBe(false);
    expect(wrapper.findAll("[data-xray-icon]")).toHaveLength(3);
  });

  it("keeps the network it shows on its own through a read that failed", async () => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    await wrapper.find("[data-xray-only=zigbee]").trigger("click");

    fake.state.refuseXrayConnections = {
      code: "unknown_error",
      message: "Boom",
    };
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    expect(wrapper.find("[data-xray-problem]").exists()).toBe(true);
    fake.state.refuseXrayConnections = undefined;
    await wrapper.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(
      wrapper.find("[data-xray-only=zigbee]").attributes("aria-pressed"),
    ).toBe("true");
  });

  it("keeps the lens into a room, and back to the whole home", async () => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );

    expect(wrapper.find("[data-xray-area]").attributes("href")).toBe(
      "/xray/area/kitchen?view=picture&lens=connections",
    );
  });

  it("lets go of a network that is no longer there", async () => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    await wrapper.find("[data-xray-only=zigbee]").trigger("click");

    // The Zigbee network goes; Z-Wave stays.
    fake.state.xrayLinks = {
      links: [
        link("plug", "coordinator", {
          protocol: "zwave",
          entry_id: "zwave-entry",
          to_home: true,
        }),
      ],
      signals: [],
      sources: [],
    };
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    expect(wrapper.find("[data-xray-only=zigbee]").exists()).toBe(false);
    // All is pressed again, and nothing is faded.
    expect(
      wrapper.find("[data-xray-only] > button").attributes("aria-pressed"),
    ).toBe("true");
    expect(wrapper.find("[data-xray-icon][style*='opacity']").exists()).toBe(
      false,
    );
  });
});

describe("the access points, switches and routers of the whole home", () => {
  /**
   * An Omada access point with a phone on its Wi-Fi, and nothing said of
   * what it hangs on: no line of the whole home starts or ends at it.
   */
  const omada = () => {
    const fake = homeAssistant();
    fake.state.xray = xrayOverview({
      floors: [],
      areas: [
        {
          id: "hallway",
          name: "Hallway",
          floor: null,
          icon: null,
          outside: false,
          outside_from: null,
          devices: ["ap", "phone"],
        },
      ],
      devices: [
        device("ap", {
          name: "Hallway access point",
          integration: "tplink_omada",
        }),
        device("phone", { name: "Phone", integration: "mobile_app" }),
      ],
      counts: {
        floors: 0,
        areas: 1,
        devices: 2,
        things: 2,
        entities: 2,
        hubs: 0,
        no_room: 0,
        services: 0,
        unavailable: 0,
        disabled: 0,
      },
    });
    const wifi = {
      protocol: "wifi",
      source: "tplink_omada",
      entry_id: "omada-entry",
      known_from: "client_table",
      unit: "dBm",
      value: -55,
    };
    fake.state.xrayLinks = {
      links: [link("phone", "ap", wifi)],
      signals: [],
      sources: [
        {
          protocol: "wifi",
          integration: "tplink_omada",
          entry_id: "omada-entry",
          title: "Omada",
          problem: null,
          listen_only: [],
        },
      ],
    };
    return fake;
  };

  it("lists an access point whose only clients have no device", async () => {
    // Its phone is only counted, and leaves no link: it passes on all the
    // same, so the backend says `passes_on` too.
    const fake = omada();
    fake.state.xrayLinks = {
      ...fake.state.xrayLinks,
      links: [],
      unnamed: [
        {
          protocol: "wifi",
          entry_id: "omada-entry",
          node: "ap",
          device: "ap",
          count: 1,
        },
      ],
    } as typeof fake.state.xrayLinks;
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=list&lens=connections",
    );

    const row = wrapper.find("[data-xray-passing-row=ap]");
    expect(row.exists()).toBe(true);
  });

  it("lists an access point with no uplink read", async () => {
    const { hass } = omada();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=list&lens=connections",
    );

    const rows = wrapper
      .findAll("[data-xray-passing-row]")
      .map((row) => row.attributes("data-xray-passing-row"));
    expect(rows).toEqual(["ap"]);
  });
});

/**
 * Two floors, a garden on none and a lamp in no room yet, over Zigbee and
 * Thread: two border routers Home Assistant has no device for, one reached
 * from upstairs, one from the garden. The box of nodes goes under it all,
 * and the lines to it run the longest way of the house.
 */
const house = () => {
  const fake = homeAssistant();
  const area = (
    id: string,
    name: string,
    floor: string | null,
    devices: string[],
  ) => ({
    id,
    name,
    floor,
    icon: null,
    outside: false,
    outside_from: null,
    devices,
  });
  fake.state.xray = xrayOverview({
    floors: [
      {
        id: "up",
        name: "First floor",
        level: 1,
        icon: null,
        outside: false,
        position: 0,
        areas: ["bedroom", "office"],
      },
      {
        id: "ground",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        position: 1,
        areas: ["living", "kitchen"],
      },
    ],
    areas: [
      area("bedroom", "Bedroom", "up", ["bed_plug", "bed_sensor"]),
      area("office", "Office", "up", ["desk_plug"]),
      area("living", "Living room", "ground", ["coordinator", "tv_plug"]),
      area("kitchen", "Kitchen", "ground", ["fridge_plug"]),
      area("garden", "Garden", null, ["shed_plug", "pond_sensor"]),
    ],
    devices: [
      device("coordinator", { name: "Coordinator", kind: "hub" }),
      device("tv_plug", { name: "TV plug" }),
      device("fridge_plug", { name: "Fridge plug" }),
      device("desk_plug", { name: "Desk plug" }),
      device("bed_plug", { name: "Bed plug", integration: "matter" }),
      device("bed_sensor", { name: "Bed sensor", integration: "matter" }),
      device("shed_plug", { name: "Shed plug", integration: "matter" }),
      device("pond_sensor", { name: "Pond sensor", integration: "matter" }),
      device("hall_lamp", { name: "Hall lamp" }),
    ],
    no_room: ["hall_lamp"],
    counts: {
      floors: 2,
      areas: 5,
      devices: 9,
      things: 9,
      entities: 9,
      hubs: 1,
      no_room: 1,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });
  const thread = {
    protocol: "thread",
    source: "matter",
    entry_id: "matter-entry",
    known_from: "hearing",
  } as const;
  fake.state.xrayLinks = {
    links: [
      link("tv_plug", "coordinator", { to_home: true }),
      link("fridge_plug", "tv_plug"),
      link("desk_plug", "fridge_plug"),
      link("hall_lamp", "desk_plug", { known_from: "child" }),
      link("bed_plug", "", {
        ...thread,
        to: null,
        to_node: "br-up",
        to_name: "Bedroom border router",
        to_home: true,
      }),
      link("bed_sensor", "bed_plug", { ...thread, known_from: "child" }),
      link("shed_plug", "", {
        ...thread,
        to: null,
        to_node: "br-shed",
        to_name: "Shed border router",
        to_home: true,
      }),
      link("pond_sensor", "shed_plug", { ...thread, known_from: "child" }),
    ],
    signals: [],
    sources: [
      {
        protocol: "zigbee",
        integration: "zha",
        entry_id: "zha-entry",
        title: "Zigbee",
        problem: null,
        listen_only: [],
      },
      {
        protocol: "thread",
        integration: "matter",
        entry_id: "matter-entry",
        title: "Matter",
        problem: null,
        listen_only: [],
      },
    ],
  };
  return fake;
};

/**
 * A busy house: a floor with a long name, a room of eight Zigbee relays,
 * an empty storage room and a room of nine relays that each reach the
 * other side over it, and an attic of eight Thread plugs that each reach
 * a border router Home Assistant has no device for. Every relay and plug
 * passes a sensor on: only those draw a line. An access point in the east
 * wing hangs off the router in the west wing, over Wi-Fi, one on the
 * porch hangs off that, and one in the loft upstairs off the porch's.
 * Zigbee sensors in the porch and the loft push both access points to
 * the right of their rooms.
 */
const busyHouse = () => {
  const fake = homeAssistant();
  const range = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);
  const west = range("west_relay_", 8);
  const east = range("east_relay_", 9);
  const attic = range("attic_plug_", 8);
  const eastSensors = range("east_sensor_", 9);
  const atticSensors = range("attic_sensor_", 8);
  const loftSensors = range("loft_sensor_", 6);
  const porchSensors = range("porch_sensor_", 6);
  fake.state.xray = xrayOverview({
    floors: [
      {
        id: "up",
        name: "Attic",
        level: 1,
        icon: null,
        outside: false,
        position: 0,
        areas: ["attic", "loft"],
      },
      {
        id: "ground",
        name: "Ground floor, with the stairs, the landing and the hall",
        level: 0,
        icon: null,
        outside: false,
        position: 1,
        areas: ["west", "storage", "east", "porch"],
      },
    ],
    areas: [
      {
        id: "attic",
        name: "Attic",
        floor: "up",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [...attic, ...atticSensors],
      },
      {
        id: "loft",
        name: "Loft",
        floor: "up",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [...loftSensors, "loft_ap", "loft_phone"],
      },
      {
        id: "west",
        name: "West wing",
        floor: "ground",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [...west, "west_router"],
      },
      {
        id: "storage",
        name: "Storage",
        floor: "ground",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [],
      },
      {
        id: "east",
        name: "East wing",
        floor: "ground",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [...east, ...eastSensors, "east_ap", "east_phone"],
      },
      {
        id: "porch",
        name: "Porch",
        floor: "ground",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [...porchSensors, "porch_ap"],
      },
    ],
    devices: [
      device(west[0]!, { name: "Coordinator", kind: "hub" }),
      ...west.slice(1).map((id) => device(id, { name: id })),
      ...east.map((id) => device(id, { name: id })),
      ...attic.map((id) => device(id, { name: id, integration: "matter" })),
      ...eastSensors.map((id) => device(id, { name: id })),
      device("west_router", { name: "Router", integration: "tplink_omada" }),
      device("east_ap", { name: "Access point", integration: "tplink_omada" }),
      device("east_phone", { name: "Phone", integration: "tplink_omada" }),
      device("loft_ap", {
        name: "Loft access point",
        integration: "tplink_omada",
      }),
      ...[...loftSensors, ...porchSensors].map((id) =>
        device(id, { name: id }),
      ),
      device("porch_ap", {
        name: "Porch access point",
        integration: "tplink_omada",
      }),
      device("loft_phone", { name: "Tablet", integration: "tplink_omada" }),
      ...atticSensors.map((id) =>
        device(id, { name: id, integration: "matter" }),
      ),
    ],
    no_room: [],
    counts: {
      floors: 2,
      areas: 6,
      devices: 60,
      things: 60,
      entities: 60,
      hubs: 1,
      no_room: 0,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });
  const wifi = {
    protocol: "wifi",
    source: "tplink_omada",
    entry_id: "omada-entry",
    known_from: "client_table",
    unit: "dBm",
    value: -55,
  } as const;
  fake.state.xrayLinks = {
    links: [
      ...west
        .slice(1)
        .map((id) => link(id, west[0]!, { to_home: id === west[1] })),
      ...east.slice(0, 8).map((id, index) => link(id, west[index]!)),
      link(east[8]!, east[7]!),
      ...eastSensors.map((id, index) =>
        link(id, east[index]!, { known_from: "child" }),
      ),
      ...atticSensors.map((id, index) =>
        link(id, attic[index]!, {
          protocol: "thread",
          source: "matter",
          entry_id: "matter-entry",
          known_from: "child",
        }),
      ),
      ...attic.map((id, index) =>
        link(id, "", {
          protocol: "thread",
          source: "matter",
          entry_id: "matter-entry",
          known_from: "hearing",
          to: null,
          to_node: `br-${index + 1}`,
          to_name: `Border router ${index + 1}`,
          to_home: true,
        }),
      ),
      link("east_phone", "east_ap", wifi),
      link("east_ap", "west_router", wifi),
      link("loft_phone", "loft_ap", wifi),
      link("porch_ap", "east_ap", wifi),
      link("loft_ap", "porch_ap", wifi),
      ...[...loftSensors, ...porchSensors].map((id) =>
        link(id, west[1]!, { known_from: "child" }),
      ),
    ],
    signals: [],
    sources: [
      {
        protocol: "zigbee",
        integration: "zha",
        entry_id: "zha-entry",
        title: "Zigbee",
        problem: null,
        listen_only: [],
      },
      {
        protocol: "thread",
        integration: "matter",
        entry_id: "matter-entry",
        title: "Matter",
        problem: null,
        listen_only: [],
      },
      {
        protocol: "wifi",
        integration: "tplink_omada",
        entry_id: "omada-entry",
        title: "Omada",
        problem: null,
        listen_only: [],
      },
    ],
  };
  return fake;
};

/**
 * A tall house: six rooms upstairs, an empty floor in the middle and one
 * room downstairs, whose relay, right of its eight sensors, reaches the
 * rightmost room upstairs.
 */
const tallHouse = () => {
  const fake = homeAssistant();
  const sensors = Array.from(
    { length: 8 },
    (_, index) => `hall_sensor_${index + 1}`,
  );
  const upstairs = Array.from({ length: 6 }, (_, index) => `room_${index + 1}`);
  fake.state.xray = xrayOverview({
    floors: [
      {
        id: "top",
        name: "Top floor",
        level: 2,
        icon: null,
        outside: false,
        position: 0,
        areas: upstairs,
      },
      {
        id: "middle",
        name: "Middle floor",
        level: 1,
        icon: null,
        outside: false,
        position: 1,
        areas: [],
      },
      {
        id: "ground",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        position: 2,
        areas: ["hall"],
      },
    ],
    areas: [
      ...upstairs.map((id) => ({
        id,
        name: id,
        floor: "top",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [`${id}_relay`],
      })),
      {
        id: "hall",
        name: "Hall",
        floor: "ground",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [...sensors, "hall_relay"],
      },
    ],
    devices: [
      device("room_1_relay", { name: "Coordinator", kind: "hub" }),
      ...upstairs.slice(1).map((id) => device(`${id}_relay`)),
      device("hall_relay"),
      ...sensors.map((id) => device(id)),
    ],
    no_room: [],
    counts: {
      floors: 3,
      areas: 7,
      devices: 15,
      things: 15,
      entities: 15,
      hubs: 1,
      no_room: 0,
      services: 0,
      unavailable: 0,
      disabled: 0,
    },
  });
  fake.state.xrayLinks = {
    links: [
      ...upstairs
        .slice(1)
        .map((id) =>
          link(`${id}_relay`, "room_1_relay", { to_home: id === "room_2" }),
        ),
      link("hall_relay", "room_6_relay"),
      ...sensors.map((id) => link(id, "hall_relay", { known_from: "child" })),
    ],
    signals: [],
    sources: [
      {
        protocol: "zigbee",
        integration: "zha",
        entry_id: "zha-entry",
        title: "Zigbee",
        problem: null,
        listen_only: [],
      },
    ],
  };
  return fake;
};

/** Where an element of the world is drawn, by its style. */
const topOf = (style: string | undefined) =>
  Number(/top: ([\d.]+)px/.exec(style ?? "")?.[1]);

describe("the whole home of Connections, readable", () => {
  it("puts the box of nodes under the house, the garden and No room yet", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    const nodes = wrapper.find("[data-xray-nodes]");
    expect(nodes.text()).toContain("Bedroom border router");
    expect(nodes.text()).toContain("Shed border router");
    const garden = wrapper
      .findAll("[data-xray-area]")
      .find((tile) => tile.attributes("href")?.includes("garden"))!;
    expect(topOf(nodes.attributes("style"))).toBeGreaterThan(
      topOf(garden.attributes("style")),
    );
    // Both lines to the box are drawn: the longest way of the house.
    const lines = wrapper.findAll(
      "[data-xray-lines] [data-xray-stroke][data-way=thread] path.xray-backbone",
    );
    expect(lines.length).toBeGreaterThanOrEqual(2);
  });

  it("draws a busy house, its lines kept to xray-connections-lines", async () => {
    const { hass } = busyHouse();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    expect(wrapper.find("[data-xray-nodes]").text()).toContain(
      "Border router 8",
    );
    expect(
      wrapper.findAll("[data-xray-lines] path.xray-backbone").length,
    ).toBeGreaterThan(8);
  });

  it("draws a tall house with an empty floor, its lines kept to xray-connections-lines", async () => {
    const { hass } = tallHouse();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    expect(
      wrapper.findAll("[data-xray-lines] path.xray-backbone").length,
    ).toBeGreaterThan(1);
  });

  it("opens readable, with the legend and the zoom under the house", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    const frame = wrapper.find("[data-xray-connections-frame]");
    expect(frame.exists()).toBe(true);
    expect(frame.element.closest(".xray-canvas")).toBeNull();
    expect(frame.find("ul").exists()).toBe(true);
    expect(wrapper.find(".xray-canvas[data-readable]").exists()).toBe(true);
  });

  it("puts no crumb on the whole home, only a heading a screen reader hears", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    expectReadableWholeHome(wrapper, "[data-xray-connections-frame]");
  });

  it("passes the keyboard and a pan let go of over the frame on to the house", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    await expectKeysFromTheFrame(wrapper, "[data-xray-connections-frame]");
    await expectPanEndsOverTheFrame(wrapper, "[data-xray-connections-frame]");
  });

  it("steps the other lines back while a room is pointed at or has the focus", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );
    const back = () =>
      wrapper.findAll("[data-xray-lines] [data-xray-stroke][data-stepped-back]")
        .length;
    const all = wrapper.findAll("[data-xray-lines] [data-xray-stroke]").length;
    const bedroom = wrapper
      .findAll("[data-xray-area]")
      .find((tile) => tile.attributes("href")?.includes("bedroom"))!;
    expect(back()).toBe(0);

    await bedroom.trigger("pointerenter");
    // The bed plug's way to its border router and the bed sensor's own way
    // to the plug stay, drawn last, on top: every other line steps back.
    expect(back()).toBe(all - 2);
    const groups = wrapper.findAll("[data-xray-lines] [data-xray-stroke]");
    const last = groups[groups.length - 1]!;
    expect(last.attributes("data-stepped-back")).toBeUndefined();
    expect(last.attributes("data-way")).toBe("thread");

    await bedroom.trigger("pointerleave");
    expect(back()).toBe(0);

    await bedroom.trigger("focusin");
    expect(back()).toBe(all - 2);
    await bedroom.trigger("focusout");
    expect(back()).toBe(0);

    // The pointer passing over a room with the focus leaves it followed,
    // and so does the focus leaving a room still pointed at.
    await bedroom.trigger("focusin");
    await bedroom.trigger("pointerenter");
    await bedroom.trigger("pointerleave");
    expect(back()).toBe(all - 2);
    await bedroom.trigger("pointerenter");
    await bedroom.trigger("focusout");
    expect(back()).toBe(all - 2);
    await bedroom.trigger("pointerleave");
    expect(back()).toBe(0);
  });

  it("follows the room as it is now when the home changes under the focus", async () => {
    const fake = house();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const back = () =>
      wrapper.findAll("[data-xray-lines] [data-xray-stroke][data-stepped-back]")
        .length;
    const bedroom = () =>
      wrapper
        .findAll("[data-xray-area]")
        .find((tile) => tile.attributes("href")?.includes("bedroom"))!;
    await bedroom().trigger("focusin");
    const all = wrapper.findAll("[data-xray-lines] [data-xray-stroke]").length;
    expect(back()).toBe(all - 2);

    // The bed plug moves to the office: the bedroom keeps the focus, but
    // its line is no longer the bedroom's. The bed sensor's own way to it
    // still is.
    const areas = fake.state.xray.areas;
    areas.find((area) => area.id === "bedroom")!.devices = ["bed_sensor"];
    areas.find((area) => area.id === "office")!.devices.push("bed_plug");
    fake.tickXray();
    await flushPromises();

    expect(back()).toBe(
      wrapper.findAll("[data-xray-lines] [data-xray-stroke]").length - 1,
    );
  });

  it("steps nothing back once the room followed is gone", async () => {
    const fake = house();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const back = () =>
      wrapper.findAll("[data-xray-lines] [data-xray-stroke][data-stepped-back]")
        .length;
    const bedroom = wrapper
      .findAll("[data-xray-area]")
      .find((tile) => tile.attributes("href")?.includes("bedroom"))!;
    // Pointed at and focused: not every browser says the focus left a
    // tile that is taken away.
    await bedroom.trigger("focusin");
    await bedroom.trigger("pointerenter");
    expect(back()).toBeGreaterThan(0);

    // The bedroom is removed: its devices go to the office.
    const overview = fake.state.xray;
    overview.areas = overview.areas.filter((area) => area.id !== "bedroom");
    overview.areas
      .find((area) => area.id === "office")!
      .devices.push("bed_plug", "bed_sensor");
    overview.floors[0]!.areas = ["office"];
    overview.counts.areas = 4;
    fake.tickXray();
    await flushPromises();

    expect(
      wrapper.findAll("[data-xray-lines] [data-xray-stroke]").length,
    ).toBeGreaterThan(0);
    expect(back()).toBe(0);
  });

  it("draws only the weak links of the network picked in colour, the rest of it grey", async () => {
    const { hass, state } = house();
    state.xrayLinks.links.find((each) => each.from === "desk_plug")!.strength =
      "weak";
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );

    const groups = wrapper.findAll("[data-xray-lines] [data-xray-stroke]");
    const weak = groups.filter(
      (group) =>
        group.find(".xray-backbone").attributes("data-strength") === "weak",
    );
    expect(weak.length).toBe(1);
    const others = groups.filter(
      (group) => group.attributes("data-way") !== "zigbee",
    );
    expect(others.length).toBeGreaterThan(0);
    for (const group of groups) {
      if (weak.includes(group)) {
        expect(group.attributes("data-weak-rest")).toBeUndefined();
        expect(group.attributes("data-stepped-back")).toBeUndefined();
      } else if (others.includes(group)) {
        // Another network steps back, as it does for the Zigbee chip.
        expect(group.attributes("data-weak-rest")).toBeUndefined();
        expect(group.attributes("data-stepped-back")).toBe("true");
      } else {
        // The rest of Zigbee: grey, never faint, so it keeps its contrast.
        expect(group.attributes("data-weak-rest")).toBe("true");
        expect(group.attributes("data-stepped-back")).toBeUndefined();
      }
    }
    // On top of the rest.
    expect(
      groups[groups.length - 1]!.attributes("data-weak-rest"),
    ).toBeUndefined();
  });

  it("keeps the weak links in colour while a room is pointed at or has the focus", async () => {
    const { hass, state } = house();
    state.xrayLinks.links.find((each) => each.from === "desk_plug")!.strength =
      "weak";
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );
    const weak = () =>
      wrapper
        .findAll("[data-xray-lines] [data-xray-stroke]")
        .find(
          (group) =>
            group.find(".xray-backbone").attributes("data-strength") === "weak",
        )!;
    const others = () =>
      wrapper
        .findAll("[data-xray-lines] [data-xray-stroke]")
        .filter((group) => group.attributes("data-way") !== "zigbee");
    // The bedroom has no end of the weak link.
    const bedroom = wrapper
      .findAll("[data-xray-area]")
      .find((tile) => tile.attributes("href")?.includes("bedroom"))!;

    await bedroom.trigger("pointerenter");
    expect(weak().attributes("data-stepped-back")).toBeUndefined();
    expect(weak().attributes("data-stepped-back")).toBeUndefined();
    await bedroom.trigger("pointerleave");

    await bedroom.trigger("focusin");
    expect(weak().attributes("data-stepped-back")).toBeUndefined();
    expect(weak().attributes("data-stepped-back")).toBeUndefined();
    // Other networks still step back, also the bedroom's own.
    expect(others().length).toBeGreaterThan(0);
    for (const group of others()) {
      expect(group.attributes("data-stepped-back")).toBe("true");
    }
  });

  it("steps the lines of the other networks back when one is picked", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    await wrapper.find("[data-xray-only=thread]").trigger("click");
    await flushPromises();

    const groups = wrapper.findAll("[data-xray-lines] [data-xray-stroke]");
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) {
      expect(group.attributes("data-stepped-back")).toBe(
        group.attributes("data-way") === "thread" ? undefined : "true",
      );
    }
  });
});

describe("the focus on a line of the whole home", () => {
  it("goes to the line in its place when the line with the focus is gone", async () => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const last = wrapper.findAll("[data-xray-line-hit]").slice(-1)[0]!;
    const key = last.attributes("data-xray-line-hit")!;
    (last.element as SVGElement).focus();
    expect(document.activeElement).toBe(last.element);

    // The sensor's link goes: its line with it.
    fake.state.xrayLinks.links = fake.state.xrayLinks.links.filter(
      (each) => each.from !== "sensor",
    );
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    const hits = wrapper.findAll("[data-xray-line-hit]");
    expect(
      hits.map((hit) => hit.attributes("data-xray-line-hit")),
    ).not.toContain(key);
    expect(document.activeElement).toBe(hits[hits.length - 1]!.element);
    expect(hits[hits.length - 1]!.attributes("tabindex")).toBe("0");
  });

  it("leaves a focus elsewhere where it is when a line goes", async () => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const picture = wrapper.find(".xray-canvas");
    (picture.element as HTMLElement).focus();

    fake.state.xrayLinks.links = fake.state.xrayLinks.links.filter(
      (each) => each.from !== "sensor",
    );
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    expect(wrapper.findAll("[data-xray-line-hit]").length).toBe(1);
    expect(document.activeElement).toBe(picture.element);
  });
});

describe("a picked line of the whole home, out of view", () => {
  it("leaves the weak links on the first Escape in the list, a pick kept or not", async () => {
    const { hass } = kitchen();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );
    const hit = wrapper.findAll("[data-xray-line-hit]")[0]!;
    await hit.trigger("keydown", { key: "Enter" });
    expect(hit.attributes("aria-pressed")).toBe("true");

    // The list has no card of the line: Escape there is for what it shows.
    await router.push({
      query: { ...router.currentRoute.value.query, view: "list" },
    });
    await flushPromises();
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({
      view: "list",
      lens: "connections",
    });
  });
});

describe("a device's icon on the whole home", () => {
  it("opens its room when selected, as the tile under it does", async () => {
    const { hass } = kitchen();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );
    const icon = wrapper.find("[data-xray-icon=plug]");
    const tile = wrapper.find("[data-xray-area]");

    // A link to the same room as its tile: a middle click and the menu of
    // a link act on it as on the tile, never only a replayed select.
    expect(icon.element.tagName).toBe("A");
    expect(icon.attributes("href")).toBe(tile.attributes("href"));
    // The tile is the one the keyboard reaches, and a screen reader hears.
    expect(icon.attributes("tabindex")).toBe("-1");
    expect(icon.attributes("aria-hidden")).toBe("true");

    await icon.trigger("click", { detail: 1, button: 0 });
    // Never a pick of a line on the way.
    expect(
      wrapper
        .findAll("[data-xray-line-hit]")
        .map((each) => each.attributes("aria-pressed")),
    ).not.toContain("true");

    // The room's page loads on its first visit: on a busy runner that takes
    // longer than the default second.
    await vi.waitFor(
      () => expect(router.currentRoute.value.path).toBe("/xray/area/kitchen"),
      { timeout: 10_000 },
    );
  }, 20_000);

  it("still pulls its lines forward when pointed at", async () => {
    const { hass } = kitchen();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    await wrapper
      .find("[data-xray-icon=sensor]")
      .trigger("pointerenter", { pointerType: "mouse" });
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(true);
  });

  it("lets go of a held card on Escape, and only of that, on the weak links", async () => {
    const { hass } = kitchen();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections&network=zigbee&weak=1",
    );
    const icon = wrapper.find("[data-xray-icon=sensor]");
    const mouse = (x: number, y: number) => ({
      pointerType: "mouse",
      clientX: x,
      clientY: y,
      relatedTarget: document.body,
    });
    await icon.trigger("pointerenter", mouse(20, 100));
    vi.spyOn(
      wrapper.find("[data-xray-line-card]").element,
      "getBoundingClientRect",
    ).mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 400, width: 400, height: 80 }),
    );
    await icon.trigger("pointerleave", mouse(20, 102));
    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(true);

    // One Escape, one thing: the card goes, the weak links stay.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();

    expect(wrapper.find("[data-xray-line-card]").exists()).toBe(false);
    expect(router.currentRoute.value.query.weak).toBe("1");
  });

  it.each([
    ["/xray?view=picture&lens=connections", "[data-xray-icon=sensor]"],
    [
      "/xray/area/kitchen?view=picture&lens=connections",
      "[data-xray-floor-device=sensor]",
    ],
  ])(
    "keeps its card on the way down from where the mouse last was on it, on %s",
    async (path, selector) => {
      const { hass } = kitchen();
      const { wrapper } = await mountPanel(hass, path);
      const icon = wrapper.find(selector);
      // Into the picture around it: a leave to nothing is out of the page.
      const mouse = (x: number, y: number) => ({
        pointerType: "mouse",
        clientX: x,
        clientY: y,
        relatedTarget: document.body,
      });

      await icon.trigger("pointerenter", mouse(27, 102));
      await icon.trigger("pointermove", mouse(20, 120));
      // The card under the picture, 400 wide, from 400 down.
      vi.spyOn(
        wrapper.find("[data-xray-line-card]").element,
        "getBoundingClientRect",
      ).mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 400, width: 400, height: 80 }),
      );
      // Straight down: on the way, from where it last was, not from where
      // it came onto the icon.
      await icon.trigger("pointerleave", mouse(20, 122));

      expect(wrapper.find("[data-xray-line-card]").exists()).toBe(true);
    },
  );
});

describe("a hub the picture does not draw", () => {
  /** A lock in the kitchen behind a cloud account: a service, no device to draw. */
  const lockedKitchen = () => {
    const fake = kitchen();
    fake.state.xray.devices.push(
      device("account", {
        name: "Lock account",
        kind: "service",
        integration: "nuki",
      }),
      device("lock", {
        name: "Back door",
        integration: "nuki",
        hub: "account",
        domain: "lock",
      }),
    );
    fake.state.xray.areas[0]!.devices.push("lock");
    return fake;
  };

  it("keeps the note of the hub beside the picture: its devices have no line", async () => {
    const { hass } = lockedKitchen();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    const note = wrapper.find("[data-xray-unseen='hub:account']");
    expect(note.exists()).toBe(true);
    expect(note.text()).toContain(
      'xray.connections.side.hub_text_unlined {"count":1}',
    );
  });
});

describe("a hub the picture does not draw, with a device that only listens", () => {
  /** The lock's account keeps an RTS blind too: it only listens. */
  const listeningKitchen = () => {
    const fake = kitchen();
    fake.state.xray.devices.push(
      device("account", {
        name: "Lock account",
        kind: "service",
        integration: "nuki",
      }),
      device("lock", {
        name: "Back door",
        integration: "nuki",
        hub: "account",
        domain: "lock",
      }),
      device("blind", {
        name: "Awning",
        integration: "nuki",
        hub: "account",
        domain: "cover",
      }),
    );
    fake.state.xray.areas[0]!.devices.push("lock", "blind");
    fake.state.xrayLinks.sources.push({
      protocol: "io_homecontrol",
      integration: "nuki",
      entry_id: "nuki-entry",
      title: "Lock account",
      problem: null,
      listen_only: ["blind"],
    });
    return fake;
  };

  it("counts only the devices without a line, never the one that only listens", async () => {
    const { hass } = listeningKitchen();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    // The listen-only note says the blind; the hub's says the lock.
    expect(wrapper.text()).toContain("xray.connections.side.listen_only");
    expect(wrapper.find("[data-xray-unseen='hub:account']").text()).toContain(
      'xray.connections.side.hub_text_unlined {"count":1}',
    );
  });
});

/** A tap on the picture finds what is drawn at this point of it, as it is drawn now. */
const tapFinds = (wrapper: { element: Element }, point: [number, number]) => {
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => hitsAt(wrapper.element, point),
  });
};

describe("a line picked among others under the same spot", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "elementsFromPoint");
  });

  it("says the next select lets go on the last of them, on the card and aloud", async () => {
    const { hass } = kitchen();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );
    const under = wrapper
      .findAll("[data-xray-line-hit]")
      .slice(0, 2)
      .map((hit) => hit.element);
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => under,
    });
    const card = () => wrapper.find("[data-xray-line-card]").text();
    const said = () => wrapper.find("[data-xray-line-said]").text();

    // The first of two: the next select goes on to the other.
    await wrapper.find(".xray-canvas").trigger("click", { detail: 1 });
    await flushPromises();
    expect(card()).toContain('xray.connections.line.here {"index":1');
    expect(card()).not.toContain("xray.connections.line.here_last");

    // The last: the next select lets go, and the card says so.
    await wrapper.find(".xray-canvas").trigger("click", { detail: 1 });
    await flushPromises();
    expect(card()).toContain('xray.connections.line.here_last {"index":2');
    expect(said()).toContain("xray.connections.line.here_last");
  });

  it("drops where it is among them once a live change takes one, and stays picked", async () => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const hitOf = (device: string) =>
      wrapper
        .findAll("[data-xray-line-hit]")
        .find((hit) =>
          JSON.parse(hit.attributes("data-xray-line-hit")!).includes(device),
        )!;
    const sensorLine = hitOf("sensor");
    const key = sensorLine.attributes("data-xray-line-hit");
    // Tapped at the plug, where its line starts and the sensor's ends: the
    // sensor's weak line on top, the plug's under it.
    tapFinds(wrapper, pointsOf(hitOf("coordinator").attributes("d")!)[0]!);
    await wrapper.find(".xray-canvas").trigger("click", { detail: 1 });
    await flushPromises();
    const card = () => wrapper.find("[data-xray-line-card]").text();
    expect(card()).toContain('xray.connections.line.here {"index":1');

    // A tick that changes nothing keeps it.
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    expect(card()).toContain("xray.connections.line.here");

    // The plug's link goes: one line left there, nothing to select next.
    fake.state.xrayLinks.links = fake.state.xrayLinks.links.filter(
      (each) => each.from !== "plug",
    );
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();

    const picked = wrapper
      .findAll("[data-xray-line-hit]")
      .find((hit) => hit.attributes("data-xray-line-hit") === key)!;
    expect(picked.attributes("aria-pressed")).toBe("true");
    expect(card()).not.toContain("xray.connections.line.here");
  });
});

describe("a line picked among others that a live reading restacks", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "elementsFromPoint");
  });

  it("drops the hint once the order under the spot changes, and stays picked", async () => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const hitOf = (device: string) =>
      wrapper
        .findAll("[data-xray-line-hit]")
        .find((hit) =>
          JSON.parse(hit.attributes("data-xray-line-hit")!).includes(device),
        )!;
    // Tapped at the plug, where both lines meet: the sensor's weak line is
    // drawn over the plug's, its hit on top.
    tapFinds(wrapper, pointsOf(hitOf("coordinator").attributes("d")!)[0]!);
    const card = () => wrapper.find("[data-xray-line-card]").text();
    await wrapper.find(".xray-canvas").trigger("click", { detail: 1 });
    await flushPromises();
    await wrapper.find(".xray-canvas").trigger("click", { detail: 1 });
    await flushPromises();
    expect(card()).toContain('xray.connections.line.here_last {"index":2');
    const key = hitOf("coordinator").attributes("data-xray-line-hit");

    // A tick that changes nothing keeps it.
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    expect(card()).toContain("xray.connections.line.here_last");

    // The plug's link goes weak, the sensor's strong: the plug's hit is on
    // top now, and the next select would find it first, not let go.
    fake.state.xrayLinks.links = fake.state.xrayLinks.links.map((each) =>
      each.from === "plug"
        ? { ...each, strength: "weak" }
        : each.from === "sensor"
          ? { ...each, strength: "strong", known_from: "route_table" }
          : each,
    );
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    await vi.waitFor(() =>
      expect(
        hitOf("coordinator").element.compareDocumentPosition(
          hitOf("sensor").element,
        ) & Node.DOCUMENT_POSITION_PRECEDING,
      ).toBeTruthy(),
    );

    expect(
      wrapper
        .findAll("[data-xray-line-hit]")
        .find((hit) => hit.attributes("data-xray-line-hit") === key)!
        .attributes("aria-pressed"),
    ).toBe("true");
    expect(card()).not.toContain("xray.connections.line.here");
    expect(wrapper.find("[data-xray-line-said]").text()).not.toContain(
      "xray.connections.line.here",
    );
  });
});

describe("a line picked on a trunk it shares", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "elementsFromPoint");
  });

  /** A bridge in the kitchen, two bulbs behind it in the hallway, a study. */
  const bulbsDownTheHall = () => {
    const fake = kitchen();
    fake.state.xray.devices.push(
      device("bridge", { name: "Bridge", kind: "hub", integration: "hue" }),
      device("bulb_1", { name: "Bulb 1", integration: "hue", hub: "bridge" }),
      device("bulb_2", { name: "Bulb 2", integration: "hue", hub: "bridge" }),
    );
    fake.state.xray.areas[0]!.devices.push("bridge");
    fake.state.xray.areas.push(
      {
        id: "hallway",
        name: "Hallway",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["bulb_1", "bulb_2"],
      },
      {
        id: "study",
        name: "Study",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: [],
      },
    );
    return fake;
  };

  it("drops where it is among them once one moves off it, and stays picked", async () => {
    const fake = bulbsDownTheHall();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const trunk = wrapper.find("[data-xray-trunk-hit]");
    expect(trunk.exists()).toBe(true);
    // Tapped where the trunk of the hallway reaches the bridge: both bulbs
    // on it.
    const trunkPoints = pointsOf(trunk.attributes("d")!);
    tapFinds(wrapper, trunkPoints[trunkPoints.length - 1]!);
    await wrapper.find(".xray-canvas").trigger("click", { detail: 1 });
    await flushPromises();
    const card = () => wrapper.find("[data-xray-line-card]").text();
    expect(card()).toContain('xray.connections.line.here {"index":1');
    const key = wrapper
      .find("[data-xray-line-hit][aria-pressed=true]")
      .attributes("data-xray-line-hit");

    // The second bulb goes to the study and keeps its bridge: its line is
    // still there, but no longer on the trunk under the tap.
    const areas = fake.state.xray.areas;
    areas.find((area) => area.id === "hallway")!.devices = ["bulb_1"];
    areas.find((area) => area.id === "study")!.devices = ["bulb_2"];
    fake.tickXray({ changed: ["areas"], areas: ["hallway", "study"] });
    await flushPromises();
    await vi.waitFor(() =>
      expect(
        wrapper
          .findAll("[data-xray-line-hit]")
          .some((hit) =>
            hit.attributes("data-xray-line-hit")!.includes("bulb_2"),
          ),
      ).toBe(true),
    );
    await vi.waitFor(() =>
      expect(
        wrapper.find("[data-xray-trunk-hit]").attributes("data-xray-trunk-hit"),
      ).toBe(trunk.attributes("data-xray-trunk-hit")),
    );

    const picked = wrapper
      .findAll("[data-xray-line-hit]")
      .find((hit) => hit.attributes("data-xray-line-hit") === key)!;
    expect(picked.attributes("aria-pressed")).toBe("true");
    expect(card()).not.toContain("xray.connections.line.here");
    expect(wrapper.find("[data-xray-line-said]").text()).not.toContain(
      "xray.connections.line.here",
    );
  });
});

describe("a line picked among others, the picture moved under it", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "elementsFromPoint");
  });

  /**
   * The kitchen, with a tap on the screen that finds what is drawn there:
   * through where the picture is on the screen, how far the page scrolled,
   * and as wide as the window lets the picture be. Zoomed first, the tap
   * comes while the picture glides, still where it was on the screen, or
   * once the glide ended.
   */
  const pickedAtThePlug = async ({
    zoomedFirst = false,
    glideEnded = false,
  } = {}) => {
    const fake = kitchen();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const hitOf = (device: string) =>
      wrapper
        .findAll("[data-xray-line-hit]")
        .find((hit) =>
          JSON.parse(hit.attributes("data-xray-line-hit")!).includes(device),
        )!;
    const world = () =>
      wrapper.find("[data-xray-world]").element as HTMLElement;
    const placed = () => {
      const [, x, y, scale] = /translate\((\S+)px, (\S+)px\) scale\((\S+)\)/
        .exec(world().style.transform)!
        .map(Number);
      return { x: x!, y: y!, scale: scale! };
    };
    const page: {
      scrolled: number;
      wide: number;
      onScreen?: ReturnType<typeof placed>;
    } = { scrolled: 0, wide: Infinity };
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: (x: number, y: number) => {
        if (x > page.wide) {
          return [];
        }
        const { x: left, y: top, scale } = page.onScreen ?? placed();
        return hitsAt(wrapper.element, [
          (x - left) / scale,
          (y + page.scrolled - top) / scale,
        ]);
      },
    });
    if (zoomedFirst) {
      page.onScreen = placed();
      await wrapper.find(".xray-canvas").trigger("keydown", { key: "+" });
      await flushPromises();
      expect(placed().scale).toBeGreaterThan(page.onScreen.scale);
    }
    if (glideEnded) {
      page.onScreen = undefined;
      wrapper.find("[data-xray-world]").element.dispatchEvent(
        Object.assign(new Event("transitionend", { bubbles: true }), {
          propertyName: "transform",
        }),
      );
      await flushPromises();
    }

    // At the plug, where its line starts and the sensor's ends.
    const [px, py] = pointsOf(hitOf("coordinator").attributes("d")!)[0]!;
    const { x: left, y: top, scale } = page.onScreen ?? placed();
    const at = { clientX: left + px * scale, clientY: top + py * scale };
    await wrapper.find(".xray-canvas").trigger("click", { detail: 1, ...at });
    await flushPromises();
    const card = () => wrapper.find("[data-xray-line-card]").text();
    expect(card()).toContain('xray.connections.line.here {"index":1');
    const key = wrapper
      .find("[data-xray-line-hit][aria-pressed=true]")
      .attributes("data-xray-line-hit");
    const stillPicked = () =>
      wrapper
        .findAll("[data-xray-line-hit]")
        .find((hit) => hit.attributes("data-xray-line-hit") === key)!
        .attributes("aria-pressed") === "true";
    return { fake, wrapper, placed, page, at, card, key, stillPicked };
  };

  it("drops the hint once a pan leaves nothing there, and stays picked", async () => {
    const { wrapper, placed, card, stillPicked } = await pickedAtThePlug();
    const { x: left } = placed();

    // A nudge along the line: both are still there.
    await wrapper.find(".xray-canvas").trigger("wheel", { deltaX: 2 });
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(placed().x).toBe(left - 2);
    expect(card()).toContain('xray.connections.line.here {"index":1');

    // A pan down the picture: nothing of them there any more.
    await wrapper.find(".xray-canvas").trigger("wheel", { deltaY: 200 });
    await vi.waitFor(() =>
      expect(card()).not.toContain("xray.connections.line.here"),
    );
    expect(stillPicked()).toBe(true);
    expect(wrapper.find("[data-xray-line-said]").text()).not.toContain(
      "xray.connections.line.here",
    );
  });

  it("drops the hint once the page scrolls the lines away, and stays picked", async () => {
    const { wrapper, page, card, stillPicked } = await pickedAtThePlug();
    // Whatever scrolls around the picture: the page, as a stacked floor
    // page does on a tablet.
    const scroll = (by: number) => {
      page.scrolled = by;
      wrapper.element.dispatchEvent(new Event("scroll"));
    };

    // A scroll of a pixel or two: both are still there.
    scroll(2);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(0)));
    await flushPromises();
    expect(card()).toContain('xray.connections.line.here {"index":1');

    // Scrolled on: nothing of them under the spot any more. No count, so
    // nothing to listen to a scroll for.
    const removed = vi.spyOn(window, "removeEventListener");
    scroll(200);
    await vi.waitFor(() =>
      expect(card()).not.toContain("xray.connections.line.here"),
    );
    await flushPromises();
    expect(removed.mock.calls.map(([type]) => type)).toContain("scroll");
    removed.mockRestore();
    expect(stillPicked()).toBe(true);
    expect(wrapper.find("[data-xray-line-said]").text()).not.toContain(
      "xray.connections.line.here",
    );
  });
  it("drops the hint once a glide it was picked during ends elsewhere, and stays picked", async () => {
    const { wrapper, page, card, stillPicked } = await pickedAtThePlug({
      zoomedFirst: true,
    });
    // Counted against the picture on its way: right, for then.
    expect(card()).toContain('xray.connections.line.here {"index":1');

    // The glide ends: the picture is where the zoom put it, and the spot
    // of the tap meets nothing of them.
    page.onScreen = undefined;
    wrapper.find("[data-xray-world]").element.dispatchEvent(
      Object.assign(new Event("transitionend", { bubbles: true }), {
        propertyName: "transform",
      }),
    );
    await vi.waitFor(() =>
      expect(card()).not.toContain("xray.connections.line.here"),
    );
    expect(stillPicked()).toBe(true);
  });

  it("drops the hint right away once a live change takes a line off the spot, long after a glide", async () => {
    // Zoomed, the glide over: the picture still says it glided last.
    const { fake, wrapper, placed, card, key, stillPicked } =
      await pickedAtThePlug({ zoomedFirst: true, glideEnded: true });
    const where = placed();

    // The plug drops off the coordinator: the picture is drawn again, where
    // it was, and only the sensor's line is under the spot.
    expect(key).toContain("sensor");
    fake.state.xrayLinks.links = fake.state.xrayLinks.links.filter(
      (link) => link.from !== "plug",
    );
    fake.tickXray({ changed: ["links"], areas: [] });

    // No wait for a glide that ended long ago: well before one could.
    await vi.waitFor(
      () => expect(card()).not.toContain("xray.connections.line.here"),
      { timeout: 150, interval: 5 },
    );
    expect(placed()).toEqual(where);
    expect(stillPicked()).toBe(true);
    expect(wrapper.find("[data-xray-line-said]").text()).not.toContain(
      "xray.connections.line.here",
    );
  });

  it("drops the hint once a narrower window clips the spot, and stays picked", async () => {
    const { page, at, card, stillPicked } = await pickedAtThePlug();
    const nextFrame = () =>
      new Promise((resolve) => requestAnimationFrame(() => resolve(0)));

    // Narrower, the spot still in the picture: both are still there.
    page.wide = at.clientX + 50;
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
    await flushPromises();
    expect(card()).toContain('xray.connections.line.here {"index":1');

    // Narrower than the spot: the picture and where it is did not change,
    // but nothing of them is under it any more.
    page.wide = at.clientX - 50;
    window.dispatchEvent(new Event("resize"));
    await vi.waitFor(() =>
      expect(card()).not.toContain("xray.connections.line.here"),
    );
    expect(stillPicked()).toBe(true);
  });
});

describe("a line picked where another runs beside it", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "elementsFromPoint");
  });

  it("drops the hint once a live change moves the other away, and stays picked", async () => {
    // Two bulbs beside their bridge, their lines along the same stretch.
    const fake = kitchen();
    fake.state.xray.devices.push(
      device("bridge", { name: "Bridge", kind: "hub", integration: "hue" }),
      device("bulb_1", { name: "Bulb 1", integration: "hue", hub: "bridge" }),
      device("bulb_2", { name: "Bulb 2", integration: "hue", hub: "bridge" }),
    );
    fake.state.xray.areas[0]!.devices.push("bridge", "bulb_1", "bulb_2");
    fake.state.xray.areas.push({
      id: "hallway",
      name: "Hallway",
      floor: null,
      icon: null,
      outside: false,
      outside_from: null,
      devices: [],
    });
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=picture&lens=connections",
    );
    const hitOf = (device: string) =>
      wrapper
        .findAll("[data-xray-line-hit]")
        .find((hit) =>
          JSON.parse(hit.attributes("data-xray-line-hit")!).includes(device),
        )!;
    const dOf = (device: string) => hitOf(device).attributes("d")!;

    // Somewhere along the second's line, well off both ends, where the
    // first runs too.
    const second = pointsOf(dOf("bulb_2"));
    const shared = second.find(
      (point, index) =>
        index > 10 &&
        index < second.length - 10 &&
        hitsAt(wrapper.element, point).length === 2,
    )!;
    expect(shared).toBeDefined();
    tapFinds(wrapper, shared);
    await wrapper.find(".xray-canvas").trigger("click", { detail: 1 });
    await flushPromises();
    const card = () => wrapper.find("[data-xray-line-card]").text();
    expect(card()).toContain('xray.connections.line.here {"index":1');
    const key = wrapper
      .find("[data-xray-line-hit][aria-pressed=true]")
      .attributes("data-xray-line-hit");

    // A tick that changes nothing keeps it.
    fake.tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    expect(card()).toContain('xray.connections.line.here {"index":1');

    // The second bulb goes to the hallway: every key, the order of the
    // lines and every trunk there stay, but nothing runs there now.
    const before = dOf("bulb_2");
    fake.state.xray.areas[0]!.devices = [
      "coordinator",
      "plug",
      "sensor",
      "bridge",
      "bulb_1",
    ];
    fake.state.xray.areas[1]!.devices = ["bulb_2"];
    fake.tickXray({ changed: ["areas"], areas: ["kitchen", "hallway"] });
    await flushPromises();
    await vi.waitFor(() => expect(dOf("bulb_2")).not.toBe(before));
    await flushPromises();

    expect(
      wrapper
        .findAll("[data-xray-line-hit]")
        .find((hit) => hit.attributes("data-xray-line-hit") === key)!
        .attributes("aria-pressed"),
    ).toBe("true");
    expect(card()).not.toContain("xray.connections.line.here");
    expect(wrapper.find("[data-xray-line-said]").text()).not.toContain(
      "xray.connections.line.here",
    );
  });
});

describe("a room full of devices on one network", () => {
  /** A coordinator and twelve sensors that each reach it on their own. */
  const crowdedKitchen = () => {
    const fake = kitchen();
    const sensors = Array.from(
      { length: 12 },
      (_, index) => `sensor_${String(index + 1).padStart(2, "0")}`,
    );
    fake.state.xray.devices = [
      device("coordinator", { name: "Coordinator", kind: "hub" }),
      ...sensors.map((id) => device(id, { name: id })),
    ];
    fake.state.xray.areas[0]!.devices = ["coordinator", ...sensors];
    fake.state.xrayLinks.links = sensors.map((id) =>
      link(id, "coordinator", { to_home: true }),
    );
    return fake;
  };

  it("draws a line of its own for each of them", async () => {
    // Laid out at every width, the lines go around the icons in their way:
    // see `xray-connections-lines.test.ts`, which draws this home too.
    const { hass } = crowdedKitchen();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    expect(wrapper.findAll("[data-xray-line-hit]")).toHaveLength(12);
  });
});

describe("bulbs in no room yet, behind a hub in a room", () => {
  /** Three bulbs side by side in No room yet, their bridge in the kitchen. */
  const bulbsWithoutRoom = () => {
    const fake = kitchen();
    fake.state.xray.devices.push(
      device("bridge", { name: "Bridge", kind: "hub", integration: "hue" }),
      ...["bulb_1", "bulb_2", "bulb_3"].map((id, index) =>
        device(id, {
          name: `Bulb ${index + 1}`,
          integration: "hue",
          hub: "bridge",
        }),
      ),
    );
    fake.state.xray.areas[0]!.devices.push("bridge");
    fake.state.xray.no_room = ["bulb_1", "bulb_2", "bulb_3"];
    return fake;
  };

  it("draws each bulb's line to its bridge", async () => {
    // Laid out at every width, the middle one's line goes past its
    // neighbours: see `xray-connections-lines.test.ts`, which draws this
    // home too.
    const { hass } = bulbsWithoutRoom();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    for (const bulb of ["bulb_1", "bulb_2", "bulb_3"]) {
      // A link to No room yet, as the corner under it.
      expect(
        wrapper.find(`[data-xray-icon=${bulb}]`).attributes("href"),
      ).toMatch(/^\/xray\/no-room/);
    }
    expect(
      wrapper
        .findAll("[data-xray-line-hit]")
        .filter((hit) =>
          hit.attributes("data-xray-line-hit")!.includes("bulb_"),
        ),
    ).toHaveLength(3);
  });
});
