/** The X-ray page: the whole home, followed live, behind both its doors. */
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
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

/** A home of two floors: a kitchen downstairs, a bedroom upstairs. */
const twoFloors = (): XrayOverview =>
  xrayOverview({
    floors: [
      {
        id: "up",
        name: "First floor",
        level: 1,
        icon: null,
        areas: ["bedroom"],
      },
      {
        id: "down",
        name: "Ground floor",
        level: 0,
        icon: null,
        areas: ["kitchen"],
      },
    ],
    areas: [
      {
        id: "bedroom",
        name: "Bedroom",
        floor: "up",
        icon: "mdi:bed",
        devices: ["lamp", "sensor"],
      },
      {
        id: "kitchen",
        name: "Kitchen",
        floor: "down",
        icon: "mdi:stove",
        devices: ["fridge", "weather"],
      },
    ],
    devices: [
      device("lamp", { name: "Ceiling light", state: "unavailable" }),
      device("sensor", { name: "Plant sensor", battery: 8, battery_low: true }),
      device("fridge", { name: "Fridge" }),
      device("weather", { name: "Forecast", kind: "service" }),
      device("stick", { name: "Zigbee stick", kind: "hub" }),
    ],
    no_room: ["stick"],
    counts: {
      floors: 2,
      areas: 2,
      devices: 5,
      things: 5,
      entities: 21,
      hubs: 1,
      no_room: 1,
      services: 1,
      unavailable: 1,
      disabled: 0,
    },
  });

const overviewAsks = (callWS: ReturnType<typeof homeAssistant>["callWS"]) =>
  callWS.mock.calls.filter(
    ([message]) => message.type === "spook/xray/overview",
  ).length;

describe("X-ray in Spook's panel", () => {
  it("is a tab, right after Things", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/");

    const tabs = wrapper.findAll("[role=tab]").map((tab) => tab.text());
    const things = tabs.findIndex((tab) => tab.includes("shell.tabs.things"));
    expect(tabs[things + 1]).toContain("shell.tabs.xray");
  });

  it("gives the page all the room under the tabs, without the greeting", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper } = await mountPanel(hass, "/xray");

    expect(wrapper.text()).not.toContain("shell.greeting");
    expect(wrapper.find("[role=tablist]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-page]").exists()).toBe(true);
  });

  it("keeps the X-ray tab selected inside a room", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/xray/area/kitchen");

    const selected = wrapper.find("[role=tab][aria-selected=true]");
    expect(selected.text()).toContain("shell.tabs.xray");
  });
});

describe("the picture", () => {
  it("draws every area as a link with a whole sentence, and steps inside", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper, router } = await mountPanel(hass, "/xray");

    const areas = wrapper.findAll("[data-xray-area]");
    expect(areas).toHaveLength(2);
    const bedroom = areas.find((area) =>
      area.attributes("href")?.endsWith("/xray/area/bedroom"),
    );
    expect(bedroom?.attributes("aria-label")).toContain(
      'xray.area.label {"area":"Bedroom","count":2}',
    );
    // What needs a look, in the same sentence, the worst first.
    expect(bedroom?.attributes("aria-label")).toContain(
      'xray.area.unreachable_one {"device":"Ceiling light"}',
    );

    await bedroom!.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/xray/area/bedroom");
    expect(wrapper.find("[data-xray-area]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-page]").exists()).toBe(true);
  });

  it("leaves services out of the squares, and counts them in a sentence", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper } = await mountPanel(hass, "/xray");

    const kitchen = wrapper
      .findAll("[data-xray-area]")
      .find((area) => area.attributes("href")?.endsWith("/kitchen"));
    expect(kitchen?.findAll(".xray-square")).toHaveLength(1);
    expect(wrapper.find("[data-xray-services]").text()).toContain(
      'xray.side.services_text {"count":1}',
    );
  });

  it("puts the things without a room in their corner", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper } = await mountPanel(hass, "/xray");

    const corner = wrapper.find("[data-xray-corner]");
    expect(corner.attributes("aria-label")).toContain(
      'xray.corner.label {"count":1}',
    );
    expect(corner.find('.xray-square[data-mark="hub"]').exists()).toBe(true);
  });

  it("says what is worth a look beside the picture", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper } = await mountPanel(hass, "/xray");

    const looks = wrapper
      .findAll("[data-xray-look]")
      .map((row) => row.attributes("data-xray-look"));
    expect(looks).toEqual(["unreachable", "low", "no_room"]);
    // Named, with where they are, in one sentence.
    const unreachable = wrapper.find('[data-xray-look="unreachable"]').text();
    expect(unreachable).toContain("xray.side.in_area");
    expect(unreachable).toContain("Ceiling light");
    expect(wrapper.find('[data-xray-glance="services"]').text()).toContain("1");
  });

  it("asks for the whole home again on every change", async () => {
    const { hass, state, callWS, tickXray } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper } = await mountPanel(hass, "/xray");
    expect(overviewAsks(callWS)).toBe(1);

    state.xray.areas[1]!.name = "Cuisine";
    tickXray();
    await flushPromises();

    expect(overviewAsks(callWS)).toBe(2);
    expect(wrapper.text()).toContain("Cuisine");
  });

  it("asks once more, not once per change, while an answer is on its way", async () => {
    const { hass, state, callWS, tickXray } = homeAssistant();
    state.xray = twoFloors();
    await mountPanel(hass, "/xray");

    tickXray();
    tickXray();
    tickXray();
    await flushPromises();

    expect(overviewAsks(callWS)).toBe(3);
  });
});

describe("when there is nothing to draw", () => {
  it("says the home has no rooms yet, and where to make them", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/xray");

    expect(wrapper.find("[data-xray-empty]").text()).toContain(
      "xray.empty.title",
    );
    expect(wrapper.find("[data-xray-empty] a").attributes("href")).toBe(
      "/config/areas/dashboard",
    );
  });

  it("waits for Spook when it unloads, and draws again once it is back", async () => {
    vi.useFakeTimers();
    const { hass, state, xrayUnloaded, followsXray } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper } = await mountPanel(hass, "/xray");

    state.refuseXraySubscribe = { code: "not_loaded", message: "Not now" };
    xrayUnloaded();
    await flushPromises();
    expect(wrapper.find("[data-xray-problem]").text()).toContain(
      "xray.problems.not_loaded",
    );
    expect(wrapper.find("[data-xray-area]").exists()).toBe(false);

    state.refuseXraySubscribe = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(followsXray()).toBe(true);
    expect(wrapper.findAll("[data-xray-area]")).toHaveLength(2);
  });

  it("stops asking when Home Assistant refuses for good", async () => {
    vi.useFakeTimers();
    const { hass, state, callWS } = homeAssistant();
    state.refuseXray = { code: "unauthorized", message: "No" };
    const { wrapper } = await mountPanel(hass, "/xray");

    expect(wrapper.find("[data-xray-problem]").text()).toContain(
      "xray.problems.failed",
    );
    await vi.advanceTimersByTimeAsync(RETRY_AFTER * 3);
    expect(overviewAsks(callWS)).toBe(1);
  });
});

describe("X-ray's own door in the sidebar", () => {
  it("shows X-ray alone, with a bar of its own and the way to Spook", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper } = await mountPanel(hass, "/xray", "xray");

    const bar = wrapper.find("[data-xray-bar]");
    expect(bar.text()).toContain("xray.title");
    expect(bar.text()).toContain("xray.by_spook");
    expect(bar.find("a[href='/spook']").text()).toContain("xray.open_spook");
    expect(wrapper.find("[role=tablist]").exists()).toBe(false);
    expect(wrapper.findAll("[data-xray-area]")).toHaveLength(2);
  });
});
