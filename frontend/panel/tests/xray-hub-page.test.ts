/** A hub under the What uses it lens of X-ray: if it went away. */
import type { XrayFocus } from "@spook/shared/websocket/xray-focus";
import type { XrayBehindPlace } from "@spook/shared/websocket/xray-impact";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});
enableAutoUnmount(afterEach);

const overviewDevice = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  kind: "device",
  integration: "zha",
  hub: null,
  part_of: null,
  same_as: [],
  state: "ok",
  battery: null,
  domain: null,
  integration_name: "Zigbee",
  battery_low: false,
  area_inherited: false,
  area_from_whole: false,
  icon: null,
  twin_of: null,
  ...overrides,
});

const place = (
  id: string,
  overrides: Partial<XrayBehindPlace> = {},
): XrayBehindPlace => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  edit_url: null,
  off: null,
  blueprint: null,
  device: false,
  entities: [],
  through: [],
  unsure: [],
  roles: [],
  ...overrides,
});

/** Thirty lamps on the landing, all behind one stick. */
const LAMPS = Array.from({ length: 30 }, (_, index) => `lamp${index}`);

const focusOf = (state: XrayDevice["state"] = "ok"): XrayFocus => ({
  entity: null,
  device: {
    ...overviewDevice("stick", { name: "Zigbee stick", kind: "hub", state }),
    area: "landing",
    unavailable_since: null,
    manufacturer: null,
    model: null,
    entities: [],
    entities_elsewhere: [],
    entities_not_shown: 0,
  },
  area: { id: "landing", name: "Landing", floor: null, icon: null, things: 31 },
  floor: null,
  way_home: [],
  route: [],
  route_known: false,
  links: [],
  route_sources: [],
  route_tried: [],
  behind: [],
  parts: [],
  others: {},
  signals: [],
  listen_only: false,
  pages: { device: "/config/devices/device/stick", entities: {} },
});

const home = (state: XrayDevice["state"] = "ok") => {
  const fake = homeAssistant();
  fake.state.xray = xrayOverview({
    areas: [
      {
        id: "landing",
        name: "Landing",
        floor: null,
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["stick", ...LAMPS],
      },
    ],
    devices: [
      overviewDevice("stick", { name: "Zigbee stick", kind: "hub" }),
      ...LAMPS.map((id) => overviewDevice(id, { hub: "stick" })),
      overviewDevice("tv", { integration_name: "Google Cast" }),
    ],
    no_room: ["tv"],
  });
  fake.state.xrayImpact.behind.devices = [...LAMPS];
  fake.state.xrayImpact.behind.another_network = ["tv"];
  fake.state.xrayImpact.behind.uses.automation = [
    place("automation.night", { roles: ["starts"], devices: ["lamp0"] }),
    place("cast", { roles: ["does"], devices: ["tv"], another_network: true }),
  ];
  fake.state.xrayImpact.behind.reached.script = [
    place("script.path", {
      roles: ["checks"],
      through: [{ kind: "area", id: "landing", name: "Landing" }],
      devices: ["lamp1"],
      behind: 1,
      of: 4,
    }),
  ];

  const faked = fake.callWS.getMockImplementation()!;
  fake.callWS.mockImplementation((async (message: Record<string, unknown>) =>
    message.type === "spook/xray/focus"
      ? focusOf(state)
      : faked(message)) as typeof faked);
  return fake;
};

const PAGE = "/xray/device/stick?view=list&lens=who_uses";

describe("a hub under the What uses it lens", () => {
  it("says what leans on it, titled with the device's own name", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(wrapper.find("[data-xray-hub-head]").text()).toContain(
      'xray.uses.hub.title {"device":"Zigbee stick"}',
    );
    expect(wrapper.find("[data-xray-hub-head]").text()).toContain(
      "xray.uses.hub.lead.ok",
    );
    // Not the page of a device with nothing behind it.
    expect(wrapper.find("[data-xray-impact-list]").exists()).toBe(false);
  });

  it("says it is not reachable now, when it is not, never that nothing is wrong", async () => {
    const { hass } = home("unavailable");
    const { wrapper } = await mountPanel(hass, PAGE);

    const head = wrapper.find("[data-xray-hub-head]").text();
    expect(head).toContain("xray.uses.hub.lead.unavailable");
    expect(head).not.toContain("xray.uses.hub.lead.ok");
  });

  it("keeps the device page for a device with nothing behind it", async () => {
    const { hass, state } = home();
    state.xrayImpact.behind.devices = [];
    state.xrayImpact.behind.another_network = [];
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(wrapper.find("[data-xray-hub-list]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-impact-list]").exists()).toBe(true);
  });

  it("lists every device behind it, never cut short", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(
      wrapper.findAll("[data-xray-hub-devices] [data-xray-hub-device]"),
    ).toHaveLength(LAMPS.length);
  });

  it("draws a few on a floor in the picture, and says how many more", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/device/stick?view=picture&lens=who_uses",
    );
    await flushPromises();

    const floor = wrapper.find("[data-xray-hub-behind] [data-xray-hub-floor]");
    expect(floor.text()).toContain('xray.uses.hub.more {"count":18}');
    // An icon without a word: its name on hover, and for a screen reader.
    const tile = floor.find("[data-xray-hub-tile]");
    expect(tile.attributes("title")).toBe("Lamp0");
    expect(tile.attributes("aria-label")).toBe("Lamp0");
  });

  it("counts only what is sure in the headline", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    // Night only: not the one past a twin, not the one through a room.
    expect(wrapper.find("[data-xray-hub-say]").text()).toContain(
      'xray.uses.hub.places {"count":1}',
    );
    expect(wrapper.find("[data-xray-hub-quiet]").text()).toContain(
      'xray.uses.hub.quiet {"count":30}',
    );
    // What may find another way is not under "Goes quiet with it".
    expect(
      wrapper.find("[data-xray-hub-quiet] [data-xray-hub-may]").exists(),
    ).toBe(false);
    expect(wrapper.find("[data-xray-hub-may]").text()).toContain(
      'xray.uses.hub.quiet {"count":1}',
    );
    // Both are said, apart.
    expect(wrapper.find("[data-xray-hub-section=reached]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-hub-section=may]").exists()).toBe(true);
  });

  it("offers nothing to remove, and never says what would keep working", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    expect(
      wrapper.find("[data-xray-hub-say]").findAll("a, button"),
    ).toHaveLength(0);
    expect(wrapper.find("[data-xray-hub-side]").text()).toContain(
      "xray.uses.hub.not_behind_title",
    );
    // A network's name never reads as a device: each says what it is.
    expect(wrapper.find("[data-xray-hub-not-behind]").text()).toContain(
      'xray.uses.hub.not_behind_network {"count":1}',
    );
    expect(wrapper.text()).not.toMatch(/keep_working|remove|delete|clean/);
    // The way home and the device's page stay where they always are.
    expect(wrapper.find("[data-xray-impact-way-home]").exists()).toBe(true);
  });

  it("says what names the hub itself the way the device page does", async () => {
    const { hass, state } = home();
    state.xrayImpact.uses.automation = [
      place("reboot", { entities: ["switch.stick_led"], off: "disabled" }),
    ];
    const { wrapper } = await mountPanel(hass, PAGE);

    const row = wrapper
      .find("[data-xray-hub-section=hub_only]")
      .find("li")
      .text();
    expect(row).toContain("xray.uses.device.how.entities");
    expect(row).not.toContain("xray.uses.device.how.device");
    expect(row).toContain("xray.uses.device.off.disabled");
  });

  it("names every hub and network apart, never folded into one row", async () => {
    const { hass, state } = home();
    // Six networks and a hub of their own, more than fit in a few rows.
    const networks = ["Hue", "Matter", "Thread", "Z-Wave", "Wi-Fi", "KNX"];
    state.xray.devices.push(
      ...networks.map((network) =>
        overviewDevice(network.toLowerCase(), { integration_name: network }),
      ),
      overviewDevice("bridge", { name: "Bridge", kind: "hub" }),
      overviewDevice("bulb", { hub: "bridge" }),
    );
    const { wrapper } = await mountPanel(hass, PAGE);

    const side = wrapper.find("[data-xray-hub-not-behind]").text();
    for (const network of networks) {
      expect(side).toContain(network);
    }
    expect(side).toContain('xray.uses.hub.not_behind_hub {"count":1}');
    expect(side).not.toContain("not_behind_unnamed");
  });

  it("names a few dashboards in the picture, and every one in the list", async () => {
    const { hass, state } = home();
    const boards = ["a", "b", "c", "d", "e", "f"];
    state.xrayImpact.behind.uses.dashboard = boards.map((id) =>
      place(`board_${id}`, { roles: ["shows"], devices: ["lamp0"] }),
    );
    const { wrapper } = await mountPanel(
      hass,
      "/xray/device/stick?view=picture&lens=who_uses",
    );
    await flushPromises();

    const card = wrapper.find("[data-xray-hub-card=shows]").text();
    expect(card).toContain("xray.uses.hub.and_others");
    expect(card).not.toContain('"name":"Board_d"');
    expect(wrapper.findAll("[data-xray-hub-section=shows] li")).toHaveLength(
      boards.length,
    );
    // Each says how many it shows: its names stop at a few.
    expect(wrapper.find("[data-xray-hub-section=shows] li").text()).toContain(
      'xray.uses.hub.shows_behind {"count":1}',
    );
  });

  it("opens an automation that leans on it on its own page in X-ray", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    const night = wrapper.find(
      "[data-xray-hub-section=starts] [data-xray-impact-place='automation.night']",
    );
    expect(night.attributes("href")).toContain("/xray/place/automation.night");
    expect(night.attributes("href")).toContain("lens=who_uses");
  });

  it("keeps the lens and the view on the way up to its room", async () => {
    const { hass } = home();
    const { wrapper } = await mountPanel(hass, PAGE);

    const room = wrapper
      .findAll("nav a")
      .find((link) => link.attributes("href")?.includes("/xray/area/landing"));
    expect(room!.attributes("href")).toContain("view=list");
    expect(room!.attributes("href")).toContain("lens=who_uses");
  });
});

describe("the picture of a hub, taller than its room", () => {
  // Three cards of 200, 24 apart, beside a Behind card of 300, in a room
  // 520 high: the second card ends at 448, the third goes on to 672.
  const ROOM = 520;
  const TOPS = [24, 248, 472];

  /** Happy DOM lays nothing out: what the page measures stands in for it. */
  const laidOut = () => {
    const sizeOf = (name: "clientWidth" | "offsetWidth", value: number) =>
      vi.spyOn(HTMLElement.prototype, name, "get").mockReturnValue(value);
    sizeOf("clientWidth", 1100);
    sizeOf("offsetWidth", 1000);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
      ROOM,
    );
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(700);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.matches("[data-xray-hub-card]")) {
          const cards = [
            ...this.parentElement!.querySelectorAll("[data-xray-hub-card]"),
          ];
          return new DOMRect(600, TOPS[cards.indexOf(this)], 380, 200);
        }
        return this.matches("[data-xray-hub-behind]")
          ? new DOMRect(200, 24, 320, 300)
          : new DOMRect(0, 0, 0, 0);
      },
    );
  };
  const shownOf = (
    wrapper: Awaited<ReturnType<typeof mountPanel>>["wrapper"],
  ) =>
    Number.parseFloat(
      (wrapper.find("[data-xray-cut]").element as HTMLElement).style.height,
    );

  it("ends under a whole card at rest, and takes all its room once moved", async () => {
    laidOut();
    const { hass } = home();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/device/stick?view=picture&lens=who_uses",
    );
    await flushPromises();
    const canvas = wrapper.find("[data-xray-hub-canvas]");

    expect(wrapper.findAll("[data-xray-hub-card]")).toHaveLength(3);
    const cut = shownOf(wrapper);
    expect(cut).toBeLessThan(ROOM);
    // The box keeps its room, so the zoom on it stays where it is.
    expect((canvas.element as HTMLElement).style.height).toBe("");

    canvas.element.dispatchEvent(new WheelEvent("wheel", { deltaY: 10 }));
    await flushPromises();
    expect(shownOf(wrapper)).toBe(ROOM);
    expect(
      (wrapper.find("[data-xray-cut]").element as HTMLElement).dataset.runsOn,
    ).toBe("");
    expect(wrapper.find("[data-xray-hub-more-below]").text()).toContain(
      '{"count":1}',
    );
  });
});
