/** The lenses of X-ray, and the Connections lens on the page of the whole home. */
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RETRY_AFTER } from "../src/composables/rules";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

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
      wrapper.find("[data-xray-backbone] path.xray-backbone").attributes("d");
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

  it("draws an icon per device and the backbone over the house", async () => {
    const { hass } = kitchen();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    expect(wrapper.findAll("[data-xray-icon]")).toHaveLength(3);
    expect(wrapper.find("[data-xray-icon][data-passes-on]").exists()).toBe(
      true,
    );
    expect(
      wrapper.findAll("[data-xray-backbone] path.xray-backbone"),
    ).toHaveLength(1);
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
    expect(
      wrapper.findAll("[data-xray-backbone] path.xray-backbone"),
    ).toHaveLength(1);
  });

  it("shows one network on its own, and all again", async () => {
    const { hass } = kitchen();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=connections",
    );

    const zigbee = wrapper.find("[data-xray-only=zigbee]");
    await zigbee.trigger("click");
    expect(zigbee.attributes("aria-pressed")).toBe("true");
    await zigbee.trigger("click");
    expect(zigbee.attributes("aria-pressed")).toBe("false");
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

    expect(
      wrapper.find("[data-xray-unseen='reach_only:hue-entry']").exists(),
    ).toBe(true);
    expect(wrapper.find("[data-xray-unseen='no_routes:zigbee']").exists()).toBe(
      false,
    );
  });

  it("gives io-homecontrol its row and note, and says RTS only listens", async () => {
    const fake = kitchen();
    fake.state.xray.areas[0]!.devices.push("blinds", "shutter");
    fake.state.xray.devices.push(
      device("blinds", { name: "Blinds", integration: "overkiz" }),
      device("shutter", { name: "Shutter", integration: "overkiz" }),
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
    const note = wrapper.find("[data-xray-unseen='no_routes:io_homecontrol']");
    expect(note.text()).toContain("xray.connections.side.io_homecontrol");
    expect(note.text()).toContain("xray.connections.side.io_homecontrol_text");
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
