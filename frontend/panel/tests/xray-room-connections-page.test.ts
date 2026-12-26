/** One room through the Connections lens: its picture, and its ways in and out in words. */
import type { XrayRealLink } from "@spook/shared/websocket/xray-focus";
import type { XraySignal } from "@spook/shared/websocket/xray-links";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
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
  behind: [],
  ...overrides,
});

const signal = (
  device: string,
  overrides: Partial<XraySignal> = {},
): XraySignal => ({
  device,
  node: device,
  protocol: "zigbee",
  source: "zha",
  entry_id: "zha-entry",
  strength: "strong",
  value: 120,
  unit: "lqi",
  rssi: null,
  measured: { at: "2026-12-05T10:00:00Z", exact: true },
  status: null,
  ...overrides,
});

/**
 * A plug in the hallway, the coordinator in the meter cupboard next to it,
 * and a lamp in the bedroom upstairs behind the plug.
 */
const house = (links?: XrayRealLink[], signals: XraySignal[] = []) => {
  const fake = homeAssistant();
  fake.state.xray = xrayOverview({
    floors: [
      {
        id: "up",
        name: "First floor",
        level: 1,
        icon: null,
        outside: false,
        position: 0,
        areas: ["bedroom"],
      },
      {
        id: "down",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        position: 1,
        areas: ["hallway", "meter"],
      },
    ],
    areas: [
      {
        id: "bedroom",
        name: "Bedroom",
        floor: "up",
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["lamp"],
      },
      {
        id: "hallway",
        name: "Hallway",
        floor: "down",
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["plug"],
      },
      {
        id: "meter",
        name: "Meter cupboard",
        floor: "down",
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["coordinator"],
      },
    ],
    devices: [
      device("coordinator", { name: "Coordinator", kind: "hub" }),
      device("plug", { name: "Hallway plug" }),
      device("lamp", { name: "Lamp" }),
    ],
    counts: {
      floors: 2,
      areas: 3,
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
    links: links ?? [
      link("plug", "coordinator", { to_home: true, behind: ["plug", "lamp"] }),
      link("lamp", "plug", {
        behind: ["lamp"],
        measured: { at: null, exact: false },
      }),
    ],
    signals,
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

const say = (key: string, values?: object) =>
  values === undefined
    ? `<component.spook.config_panel.${key}>`
    : `<component.spook.config_panel.${key} ${JSON.stringify(values)}>`;

describe("one room", () => {
  it("draws the room's devices, and only the far ends in the other rooms", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=picture&lens=connections",
    );

    expect(
      wrapper
        .findAll("[data-xray-floor-device]")
        .map((each) => each.attributes("data-xray-floor-device"))
        .sort(),
    ).toEqual(["coordinator", "lamp", "plug"]);
    const rooms = wrapper.findAll("[data-xray-floor-room]");
    expect(
      rooms.map((each) => [
        each.attributes("data-xray-floor-room"),
        each.attributes("data-other") !== undefined,
      ]),
    ).toEqual([
      ["hallway", false],
      ["meter", true],
      ["bedroom", true],
    ]);
    // Another room is where a line ends: it leads there, in this lens.
    expect(rooms[2]!.attributes("href")).toBe(
      "/xray/area/bedroom?view=picture&lens=connections",
    );
    expect(wrapper.text()).toContain(say("xray.connections.room.legend_other"));
    expect(wrapper.find("[data-xray-floor-strip=above]").exists()).toBe(false);
  });

  it("shows where it is: the whole home, its floor, the room", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=picture&lens=connections",
    );

    const crumbs = wrapper.find("nav[aria-label]").findAll("a");
    expect(crumbs.map((crumb) => crumb.attributes("href"))).toEqual([
      "/xray?view=picture&lens=connections",
      "/xray/floor/down?view=picture&lens=connections",
    ]);
  });

  it("offers Connections inside a room, and stays in it through the lenses", async () => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray/area/hallway?view=picture&lens=connections",
    );

    await wrapper.find("[data-xray-lens=rooms]").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/xray/area/hallway");
  });

  it("says what leaves and what comes in, each to the device here", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=list&lens=connections",
    );

    const leaves = wrapper.find("[data-xray-room-ways=leaves]");
    expect(leaves.find("strong").text()).toBe(
      say("xray.connections.room.way", {
        from: "Hallway plug",
        to: say("xray.connections.room.in_room", {
          device: "Coordinator",
          room: "Meter cupboard",
        }),
      }),
    );
    const out = leaves.find("[data-xray-room-way]");
    expect(out.attributes("href")).toBe(
      "/xray/device/plug?view=list&lens=connections",
    );
    // Two lean on it: the plug and the lamp behind it.
    expect(out.text()).toContain(
      say("xray.connections.floor.lean", { count: 2 }),
    );
    expect(out.text()).toContain("xray.focus.route.age.");

    const comesIn = wrapper.find("[data-xray-room-ways=comes_in]");
    const lamp = comesIn.find("[data-xray-room-way]");
    expect(lamp.attributes("href")).toBe(
      "/xray/device/plug?view=list&lens=connections",
    );
    // Only its own way: nothing to count. A reading that never says when
    // gives no age.
    expect(lamp.text()).not.toContain("xray.connections.floor.lean");
    expect(lamp.text()).not.toContain("xray.focus.route.age");
  });

  it("counts a way in that carries one device other than its far end, as the picture does", async () => {
    // A router upstairs passing on one other device, as a Z-Wave route for
    // a sensor does: the picture counts one, so the words do too.
    const { hass } = house([
      link("plug", "coordinator", { to_home: true, behind: ["plug", "lamp"] }),
      link("lamp", "plug", { behind: ["coordinator"] }),
    ]);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=list&lens=connections",
    );

    const lamp = wrapper
      .find("[data-xray-room-ways=comes_in]")
      .find("[data-xray-room-way]");
    expect(lamp.text()).toContain(
      say("xray.connections.floor.lean", { count: 1 }),
    );
  });

  it("says probably of a way worked out from who hears whom", async () => {
    const { hass } = house([
      link("plug", "coordinator", { to_home: true, behind: ["plug", "lamp"] }),
      link("lamp", "plug", { behind: ["lamp"], known_from: "hearing" }),
    ]);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=list&lens=connections",
    );

    const words = (section: string) =>
      wrapper
        .find(`[data-xray-room-ways=${section}]`)
        .find("[data-words]")
        .text();
    expect(
      words("comes_in").startsWith(`${say("xray.focus.route.probably")} · `),
    ).toBe(true);
    expect(words("leaves")).not.toContain("xray.focus.route.probably");
  });

  it("names the far end of a counted line for a screen reader", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=picture&lens=connections",
    );

    expect(wrapper.text()).toContain(
      say("xray.connections.floor.lean_link", {
        from: "Hallway plug",
        to: "Coordinator",
        count: 2,
      }),
    );
  });

  it("says a weak signal of a device here, with no line to it", async () => {
    const { hass } = house([], [signal("plug", { strength: "weak" })]);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=list&lens=connections",
    );

    expect(wrapper.find("[data-xray-room-weak=plug]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-room-ways=leaves]").exists()).toBe(false);
  });

  it("keeps the legend under the picture, never on it", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=picture&lens=connections",
    );

    const legend = say("xray.connections.legend.label");
    const box = wrapper.find('[data-xray-connections] [role="group"]');
    expect(box.find(`ul[aria-label='${legend}']`).exists()).toBe(false);
    expect(
      wrapper
        .find(`[data-xray-connections] ul[aria-label='${legend}']`)
        .exists(),
    ).toBe(true);
  });

  it("explains another room only when one is drawn", async () => {
    const { hass } = house([], [signal("plug", { strength: "weak" })]);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=picture&lens=connections",
    );

    expect(wrapper.findAll("[data-xray-floor-room]")).toHaveLength(1);
    expect(wrapper.text()).not.toContain(
      say("xray.connections.room.legend_other"),
    );
  });

  it("says plainly what a bridge says of a lamp it cannot reach, never as weak", async () => {
    const { hass } = house(
      [],
      [signal("plug", { strength: null, value: null, status: "unreachable" })],
    );
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=list&lens=connections",
    );

    const row = wrapper.find("[data-xray-room-said=plug]");
    expect(row.text()).toBe(
      say("xray.focus.route.reach_unreachable", {
        by: "Zigbee",
        device: "Hallway plug",
      }),
    );
    expect(row.html()).not.toMatch(/text-(warning|error)/);
    expect(wrapper.find("[data-xray-room-weak]").exists()).toBe(false);
  });

  it("says a bridge's word is the last one heard when it does not say when", async () => {
    // A Hue Bridge whose event stream is gone: its word is not of now.
    const { hass } = house(
      [],
      [
        signal("plug", {
          strength: null,
          value: null,
          status: "unreachable",
          measured: { at: null, exact: false },
        }),
      ],
    );
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=list&lens=connections",
    );

    const values = { by: "Zigbee", device: "Hallway plug" };
    expect(wrapper.find("[data-xray-room-said=plug]").text()).toBe(
      `${say("xray.focus.route.reach_unreachable", values)} ${say(
        "xray.focus.route.reach_last",
        values,
      )}`,
    );
  });

  it("says the age of a way on a line of its own, after its words", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?view=list&lens=connections",
    );

    const out = wrapper.find(
      "[data-xray-room-ways=leaves] [data-xray-room-way]",
    );
    const words = out.find("[data-words]").text();
    const age = out.find("[data-age]").text();
    expect(words).toBe(
      [
        say("xray.focus.route.strength.strong"),
        say("xray.connections.floor.lean", { count: 2 }),
      ].join(" · "),
    );
    expect(age).toContain("xray.focus.route.age.");
  });

  it("says so when the room is gone", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/attic?view=picture&lens=connections",
    );

    expect(wrapper.find("[data-xray-missing]").text()).toContain(
      say("xray.connections.room.missing.title"),
    );
  });
});
