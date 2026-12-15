/** X-ray inside a room: followed live, a device opened, doors to step through. */
import type { HassEntity } from "@spook/shared/hass";
import type { XrayArea } from "@spook/shared/websocket/xray-area";
import type { XrayEvent } from "@spook/shared/websocket/xray-subscribe";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { areaTickMatters } from "../src/composables/xray-area";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";
import { areaAnswer, areaDevice } from "./xray-area-fixtures";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});
enableAutoUnmount(afterEach);

const overview = () =>
  xrayOverview({
    floors: [
      {
        id: "first",
        name: "First floor",
        level: 1,
        icon: null,
        outside: false,
        position: 0,
        areas: ["landing"],
      },
      {
        id: "ground",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        position: 1,
        areas: ["living", "utility"],
      },
    ],
    areas: [
      {
        id: "landing",
        name: "Landing",
        floor: "first",
        icon: "mdi:stairs",
        outside: false,
        outside_from: null,
        devices: [],
      },
      {
        id: "living",
        name: "Living room",
        floor: "ground",
        icon: "mdi:sofa",
        outside: false,
        outside_from: null,
        devices: [],
      },
      {
        id: "utility",
        name: "Utility room",
        floor: "ground",
        icon: null,
        outside: false,
        outside_from: null,
        devices: [],
      },
    ],
  });

const livingRoom = (): XrayArea =>
  areaAnswer({
    devices: [
      areaDevice("bridge", {
        name: "Hue Bridge",
        kind: "hub",
        integration: "hue",
        integration_name: "Philips Hue",
      }),
      areaDevice("climate", {
        name: "Climate sensor",
        domain: "sensor",
        hub: "coordinator",
        manufacturer: "Aqara",
        model: "lumi.weather",
        battery: 12,
        battery_low: true,
        entities: [
          {
            entity_id: "sensor.climate_temperature",
            name: "Climate sensor Temperature",
            domain: "sensor",
            icon: null,
          },
        ],
      }),
    ],
    links: [
      {
        kind: "through",
        from: "climate",
        to: "coordinator",
        outside: "coordinator",
        outside_area: "utility",
      },
      {
        kind: "through",
        from: "spot",
        to: "bridge",
        outside: "spot",
        outside_area: "landing",
      },
      {
        kind: "through",
        from: "lost",
        to: "bridge",
        outside: "lost",
        outside_area: null,
      },
    ],
    others: {
      coordinator: { name: "Zigbee coordinator", area: "utility" },
      spot: { name: "Spot", area: "landing" },
      lost: { name: "Lost bulb", area: null },
    },
  });

/**
 * Home Assistant with X-ray's area command, and a way to tick with areas.
 * The fixture's own tick says nothing about areas, which an area needs.
 */
const withArea = (answer: XrayArea | (() => XrayArea) | "not_found") => {
  const fake = homeAssistant();
  fake.state.xray = overview();
  const faked = fake.callWS.getMockImplementation()!;
  fake.callWS.mockImplementation((async (message: Record<string, unknown>) => {
    if (message.type !== "spook/xray/area") {
      return faked(message);
    }
    if (answer === "not_found") {
      throw { code: "not_found", message: "There is no area." };
    }
    return structuredClone(typeof answer === "function" ? answer() : answer);
  }) as typeof faked);

  fake.hass.states = {
    "sensor.climate_temperature": {
      entity_id: "sensor.climate_temperature",
      state: "21.5",
      attributes: { unit_of_measurement: "°C" },
    } as unknown as HassEntity,
  };
  fake.hass.formatEntityName = (state: HassEntity) =>
    state.entity_id === "sensor.climate_temperature" ? "Temperature" : "";
  fake.hass.formatEntityState = (state: HassEntity) =>
    `${state.state} ${String(state.attributes.unit_of_measurement)}`;

  const subscribe = vi.mocked(fake.hass.connection.subscribeMessage);
  const tick = (event: XrayEvent) => {
    const call = subscribe.mock.calls
      .filter(([, message]) => message.type === "spook/xray/subscribe")
      .pop();
    (call?.[0] as ((event: XrayEvent) => void) | undefined)?.(event);
  };
  const asks = () =>
    fake.callWS.mock.calls.filter(
      ([message]) => message.type === "spook/xray/area",
    );
  return { ...fake, tick, asks };
};

describe("which ticks ask again", () => {
  const view = { area: livingRoom(), overview: overview() };

  it("asks for a tick that names the room", () => {
    expect(
      areaTickMatters(
        "living",
        { changed: ["devices"], areas: ["living"] },
        view,
      ),
    ).toBe(true);
    // A device in it became reachable or not: its tile changes.
    expect(
      areaTickMatters(
        "living",
        { changed: ["states"], areas: ["living"] },
        view,
      ),
    ).toBe(true);
  });

  it("leaves a state tick about a room it has no door to", () => {
    expect(
      areaTickMatters(
        "living",
        { changed: ["states"], areas: ["bedroom"] },
        view,
      ),
    ).toBe(false);
    expect(
      areaTickMatters(
        "living",
        { changed: ["states"], areas: [null] },
        {
          ...view,
          area: { ...livingRoom(), links: [] },
        },
      ),
    ).toBe(false);
  });

  it("asks for a tick about a room behind one of its doors", () => {
    // What a door says names the devices there.
    expect(
      areaTickMatters(
        "living",
        { changed: ["devices"], areas: ["utility"] },
        view,
      ),
    ).toBe(true);
    expect(
      areaTickMatters("living", { changed: ["devices"], areas: [null] }, view),
    ).toBe(true);
  });

  it("asks for any tick before the first answer is there", () => {
    // Without an answer there are no doors to match yet, and the answer on
    // its way may be from before the change.
    expect(
      areaTickMatters(
        "living",
        { changed: ["states"], areas: ["utility"] },
        undefined,
      ),
    ).toBe(true);
  });

  it("asks for every change to the registries, wherever it is", () => {
    // A light added in the bedroom, behind the bridge here: the tick names
    // the bedroom only, and this room gets a new door.
    expect(
      areaTickMatters(
        "living",
        { changed: ["devices"], areas: ["bedroom"] },
        view,
      ),
    ).toBe(true);
    expect(
      areaTickMatters(
        "living",
        { changed: ["entities"], areas: ["bedroom"] },
        view,
      ),
    ).toBe(true);
  });

  it("asks when floors or areas change, for their names", () => {
    expect(
      areaTickMatters("living", { changed: ["floors"], areas: [] }, view),
    ).toBe(true);
    expect(
      areaTickMatters(
        "living",
        { changed: ["areas"], areas: ["bedroom"] },
        view,
      ),
    ).toBe(true);
  });
});

describe("inside a room", () => {
  it("asks for its room once the subscription is there, and again only when a tick matters", async () => {
    const { hass, tick, asks } = withArea(livingRoom);
    await mountPanel(hass, "/xray/area/living");

    expect(asks()).toHaveLength(1);
    expect(asks()[0]?.[0]).toEqual({
      type: "spook/xray/area",
      area_id: "living",
    });

    tick({ changed: ["states"], areas: ["bedroom"] });
    await flushPromises();
    expect(asks()).toHaveLength(1);

    tick({ changed: ["states"], areas: ["living"] });
    await flushPromises();
    expect(asks()).toHaveLength(2);
  });

  it("shows what a tick changed", async () => {
    let answer = livingRoom();
    const { hass, tick } = withArea(() => answer);
    const { wrapper } = await mountPanel(hass, "/xray/area/living");
    const climate = () =>
      wrapper
        .findAll("[data-xray-device]")
        .find((tile) => tile.text().includes("Climate sensor"))!;
    expect(climate().attributes("data-mark")).toBe("low");

    answer = livingRoom();
    answer.devices[1]!.state = "unavailable";
    tick({ changed: ["states"], areas: ["living"] });
    await flushPromises();
    expect(climate().attributes("data-mark")).toBe("unreachable");
  });

  it("draws a device as a button with a whole sentence", async () => {
    const { hass } = withArea(livingRoom);
    const { wrapper } = await mountPanel(hass, "/xray/area/living");

    const tiles = wrapper.findAll("[data-xray-device]");
    expect(tiles.map((tile) => tile.element.tagName)).toEqual([
      "BUTTON",
      "BUTTON",
    ]);
    const climate = tiles.find((tile) =>
      tile.text().includes("Climate sensor"),
    );
    expect(climate?.attributes("aria-label")).toBe(
      '<component.spook.config_panel.xray.room.device.label {"device":"Climate sensor"}> <component.spook.config_panel.xray.room.device.low {"level":12}>',
    );
    const bridge = tiles.find((tile) => tile.text().includes("Hue Bridge"));
    expect(bridge?.attributes("aria-label")).toContain(
      '<component.spook.config_panel.xray.room.device.hub_many {"count":2}>',
    );
    expect(bridge?.attributes("data-mark")).toBe("hub");
  });

  it("opens a device: its entities with their state, and what I know, in the address", async () => {
    const { hass } = withArea(livingRoom);
    const { wrapper, router } = await mountPanel(hass, "/xray/area/living");

    const climate = wrapper
      .findAll("[data-xray-device]")
      .find((tile) => tile.text().includes("Climate sensor"))!;
    await climate.trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.query.device).toBe("climate");
    expect(climate.attributes("aria-pressed")).toBe("true");
    expect(
      wrapper.findAll("[data-xray-entity]").map((chip) => chip.text()),
    ).toEqual(["Temperature 21.5 °C"]);

    const know = wrapper.find("[data-xray-room-side]");
    expect(know.find("h2").text()).toBe("Climate sensor");
    expect(know.find('[data-xray-know="maker"]').text()).toContain(
      '<component.spook.config_panel.xray.room.side.made_by {"manufacturer":"Aqara"}>',
    );
    expect(know.find('[data-xray-know="integration"]').text()).toContain(
      '<component.spook.config_panel.xray.room.side.through_there {"hub":"Zigbee coordinator","area":"Utility room"}>',
    );
    expect(know.find('[data-xray-know="battery"]').text()).toContain(
      '<component.spook.config_panel.xray.room.side.battery_low {"low":20}>',
    );
    expect(know.find("[data-xray-open-device]").attributes("href")).toBe(
      "/config/devices/device/climate",
    );
    expect(know.find("[data-xray-focus-device]").attributes("href")).toBe(
      "/xray/device/climate",
    );

    // Selected again, it closes.
    await climate.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query.device).toBeUndefined();
    expect(wrapper.find("[data-xray-entity]").exists()).toBe(false);
  });

  it("tells the battery the way it is low, not by the level alone", async () => {
    const battery = async (level: number, low: boolean) => {
      const { hass } = withArea(() => {
        const answer = livingRoom();
        answer.devices[1] = {
          ...answer.devices[1]!,
          battery: level,
          battery_low: low,
        };
        return answer;
      });
      const { wrapper } = await mountPanel(
        hass,
        "/xray/area/living?device=climate",
      );
      const text = wrapper.find('[data-xray-know="battery"]').text();
      wrapper.unmount();
      return text;
    };

    // Low by Spook's level.
    expect(await battery(12, true)).toContain("side.battery_low {");
    // Low while the level is not: the device says so itself.
    expect(await battery(80, true)).toContain("side.battery_low_itself");
    // Under the level, and not low: the level does not decide for it.
    const charging = await battery(5, false);
    expect(charging).toContain("side.battery_not_low");
    expect(charging).not.toContain("side.battery_fine");
    // Above the level, and not low.
    expect(await battery(80, false)).toContain("side.battery_fine");
  });

  it("opens the device the address names, and closes it with Escape", async () => {
    const { hass } = withArea(livingRoom);
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray/area/living?device=climate",
    );
    expect(wrapper.find("[data-xray-open]").exists()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(router.currentRoute.value.query.device).toBeUndefined();
  });

  it("has a door for every room a link leaves to, and No room yet goes to its own page", async () => {
    const { hass } = withArea(livingRoom);
    const { wrapper } = await mountPanel(hass, "/xray/area/living");

    const doors = wrapper.findAll("[data-xray-door]");
    expect(doors.map((door) => door.attributes("href"))).toEqual([
      "/xray/area/landing",
      "/xray/area/utility",
      "/xray/no-room",
    ]);
    expect(doors[0]?.attributes("aria-label")).toBe(
      '<component.spook.config_panel.xray.room.door.label {"area":"Landing","text":"<component.spook.config_panel.xray.room.door.there_through_one {\\"device\\":\\"Spot\\",\\"count\\":1,\\"hub\\":\\"Hue Bridge\\"}>"}>',
    );
    // The side says the same, in words.
    expect(wrapper.findAll("[data-xray-link]")).toHaveLength(3);
  });

  it("moves everything under the header down by what it takes beyond one row", async () => {
    // Happy DOM lays nothing out: the header gets the height of a name on
    // several lines, the name the height of one, and the observers fire
    // when the test says so.
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observers.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const HEAD = 80;
    const LINE = 22;
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element, pseudo) =>
        element.matches("[data-xray-room-head] > span > span")
          ? ({ lineHeight: `${LINE}px` } as CSSStyleDeclaration)
          : computed(element, pseudo),
    );
    // An own getter on HTMLElement, put back as it was after: Happy DOM
    // keeps its own on a prototype further up.
    const prototype = HTMLElement.prototype;
    const own = Object.getOwnPropertyDescriptor(prototype, "offsetHeight");
    Object.defineProperty(prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.matches("[data-xray-room-head]") ? HEAD : 0;
      },
    });

    try {
      const { hass } = withArea(livingRoom);
      const { wrapper } = await mountPanel(hass, "/xray/area/living");
      const pixels = (selector: string, name: string) =>
        Number.parseFloat(
          wrapper
            .find(selector)
            .attributes("style")!
            .match(new RegExp(`(?:^|;)\\s*${name}: ([\\d.]+)px`))![1]!,
        );
      // The groups, the doors and the lines between them move as one.
      const under = () =>
        wrapper.find("[data-xray-group]").element.parentElement!;
      const room = pixels("[data-xray-room]", "height");
      const world = pixels("[data-xray-world]", "height");
      expect(under().style.transform).toBe("translateY(0px)");
      expect(under().querySelector("[data-xray-door]")).not.toBeNull();

      for (const observer of observers) {
        observer();
      }
      await flushPromises();

      expect(under().style.transform).toBe(`translateY(${HEAD - LINE}px)`);
      expect(pixels("[data-xray-room]", "height")).toBe(room + HEAD - LINE);
      expect(pixels("[data-xray-world]", "height")).toBe(world + HEAD - LINE);
    } finally {
      if (own) {
        Object.defineProperty(prototype, "offsetHeight", own);
      } else {
        delete (prototype as unknown as Record<string, unknown>).offsetHeight;
      }
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("grows the boxes of entities with how their chips wrap", async () => {
    // Happy DOM lays nothing out: each list of chips gets a height, and the
    // observers fire when the test says so.
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observers.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const LOOSE = 232;
    const OPEN = 112;
    const prototype = HTMLElement.prototype;
    const own = Object.getOwnPropertyDescriptor(prototype, "offsetHeight");
    Object.defineProperty(prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        if (this.matches("[data-xray-loose-entities] > ul")) {
          return LOOSE;
        }
        return this.matches("[data-xray-open] > ul") ? OPEN : 0;
      },
    });

    try {
      const answer = livingRoom();
      answer.entities = [
        {
          entity_id: "input_button.console",
          name: "Console",
          domain: "input_button",
          icon: null,
        },
      ];
      const { hass } = withArea(answer);
      const { wrapper } = await mountPanel(
        hass,
        "/xray/area/living?device=climate",
      );
      for (const observer of observers) {
        observer();
      }
      await flushPromises();

      const box = (selector: string) => {
        const { style } = wrapper.find<HTMLElement>(selector).element;
        const top = Number.parseFloat(style.top);
        return { top, bottom: top + Number.parseFloat(style.height) };
      };
      const loose = box("[data-xray-loose-entities]");
      const open = box("[data-xray-open]");
      const room = box("[data-xray-room]");

      // Its chips, the head over them and the room under them.
      expect(loose.bottom - loose.top).toBe(30 + LOOSE + 12);
      expect(open.bottom - open.top).toBe(30 + OPEN + 12);
      // What is under it moves down, and the room ends under that.
      expect(open.top).toBeGreaterThan(loose.bottom);
      expect(room.bottom).toBeGreaterThan(open.bottom);
    } finally {
      if (own) {
        Object.defineProperty(prototype, "offsetHeight", own);
      } else {
        delete (prototype as unknown as Record<string, unknown>).offsetHeight;
      }
      vi.unstubAllGlobals();
    }
  });

  it("starts the room under the bar, as tall as a long name wraps it", async () => {
    // Happy DOM lays nothing out: the box gets a size, the bar a height of
    // two rows, and the observers fire when the test says so.
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observers.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const BAR = 120;
    const prototype = HTMLElement.prototype;
    const stubbed = ["clientWidth", "clientHeight", "offsetHeight"] as const;
    const own = stubbed.map((name) =>
      Object.getOwnPropertyDescriptor(prototype, name),
    );
    const stub = (name: string, get: (this: HTMLElement) => number) =>
      Object.defineProperty(prototype, name, { configurable: true, get });
    // Far taller than the room: fitted without a top, it would sit in the
    // middle, under nothing.
    stub("clientWidth", () => 2000);
    stub("clientHeight", () => 4000);
    stub("offsetHeight", function () {
      return this.matches("[data-xray-room-bar]") ? BAR : 0;
    });

    try {
      const { hass } = withArea(livingRoom);
      const { wrapper } = await mountPanel(hass, "/xray/area/living");
      for (const observer of observers) {
        observer();
      }
      await flushPromises();

      const transform = wrapper
        .find("[data-xray-world]")
        .attributes("style")!
        .match(/translate\([\d.-]+px, ([\d.-]+)px\)/)![1]!;
      // The bar sits 16 down: the room starts right under it.
      expect(Number.parseFloat(transform)).toBe(16 + BAR);
    } finally {
      stubbed.forEach((name, index) => {
        const descriptor = own[index];
        if (descriptor) {
          Object.defineProperty(prototype, name, descriptor);
        } else {
          delete (prototype as unknown as Record<string, unknown>)[name];
        }
      });
      vi.unstubAllGlobals();
    }
  });

  it("steps through a door into the next room", async () => {
    const { hass, asks } = withArea(livingRoom);
    const { wrapper, router } = await mountPanel(hass, "/xray/area/living");

    await wrapper
      .find('[data-xray-door][href="/xray/area/utility"]')
      .trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/xray/area/utility");
    expect(asks().pop()?.[0]).toEqual({
      type: "spook/xray/area",
      area_id: "utility",
    });
  });

  it("shows where you are: the whole home, the floor, the room", async () => {
    const { hass } = withArea(livingRoom);
    const { wrapper } = await mountPanel(hass, "/xray/area/living");

    const crumbs = wrapper.find("nav[aria-label]").findAll("li");
    expect(crumbs.map((crumb) => crumb.text())).toEqual([
      "<component.spook.config_panel.xray.whole_home>",
      "Ground floor",
      "Living room",
    ]);
    expect(crumbs[0]?.find("a").attributes("href")).toBe("/xray");
  });

  it("never cuts a name in where you are, and names the house when it stands alone", async () => {
    const { hass } = withArea(livingRoom);
    const { wrapper } = await mountPanel(hass, "/xray/area/living");

    const crumb = wrapper.find("[data-xray-crumb]");
    expect(crumb.html()).not.toContain("truncate");
    // On a phone the whole home is its house alone: still named, and titled.
    const home = crumb.find("[data-xray-crumb-home]");
    expect(home.attributes("title")).toBe(
      "<component.spook.config_panel.xray.whole_home>",
    );
    expect(home.find(".max-sm\\:sr-only").text()).toBe(
      "<component.spook.config_panel.xray.whole_home>",
    );
    // A whole finger, in a box of its own: never a target stretched over
    // the name beside or under it.
    expect(home.classes()).toContain("max-sm:size-11");
    expect(home.classes().filter((name) => name.includes("after:"))).toEqual(
      [],
    );
  });

  it("goes back to the whole home in the lens it came from", async () => {
    const { hass } = withArea(livingRoom);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/living?view=list&lens=who_uses",
    );

    const crumbs = wrapper.find("nav[aria-label]").findAll("li");
    expect(crumbs[0]?.find("a").attributes("href")).toBe(
      "/xray?view=list&lens=who_uses",
    );
  });

  it("keeps the lens through its doors", async () => {
    const { hass } = withArea(livingRoom);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/living?lens=who_uses",
    );

    const doors = wrapper.findAll("[data-xray-door]");
    expect(doors.map((door) => door.attributes("href"))).toEqual([
      "/xray/area/landing?lens=who_uses",
      "/xray/area/utility?lens=who_uses",
      "/xray/no-room?lens=who_uses",
    ]);
  });

  it("names the entities here without their device", async () => {
    const answer = livingRoom();
    answer.entities = [
      {
        entity_id: "input_boolean.guests",
        name: "Guests",
        domain: "input_boolean",
        icon: null,
      },
    ];
    const { hass } = withArea(answer);
    const { wrapper } = await mountPanel(hass, "/xray/area/living");

    expect(wrapper.find("[data-xray-loose-entities]").text()).toContain(
      "Guests",
    );
    expect(wrapper.find('[data-xray-note="loose"]').exists()).toBe(true);
  });
});

describe("when there is nothing to show", () => {
  it("says so kindly when the area does not exist, with the way back", async () => {
    const { hass } = withArea("not_found");
    const { wrapper } = await mountPanel(hass, "/xray/area/gone");

    const missing = wrapper.find("[data-xray-missing]");
    expect(missing.text()).toContain("xray.room.missing.title");
    expect(missing.find('a[href="/xray"]').exists()).toBe(true);
    expect(wrapper.find("[data-xray-problem]").exists()).toBe(false);
  });

  it("says a room is empty, with the way to give devices a room", async () => {
    const { hass } = withArea(areaAnswer());
    const { wrapper } = await mountPanel(hass, "/xray/area/living");

    const empty = wrapper.find("[data-xray-empty]");
    expect(empty.text()).toContain(
      'xray.room.empty.text {"area":"Living room"}',
    );
    expect(empty.find('a[href="/config/devices/dashboard"]').exists()).toBe(
      true,
    );
  });

  it("waits for Spook when it is not loaded", async () => {
    const { hass, tick } = withArea(livingRoom);
    const { wrapper } = await mountPanel(hass, "/xray/area/living");

    tick({ not_loaded: true });
    await flushPromises();
    expect(wrapper.find("[data-xray-problem]").text()).toContain(
      "xray.problems.not_loaded",
    );
  });

  it("tries again on request after a read that failed", async () => {
    const { hass, state, asks } = withArea(livingRoom);
    state.refuseXray = { code: "unknown_error", message: "No" };
    const { wrapper } = await mountPanel(hass, "/xray/area/living");

    expect(wrapper.find("[data-xray-problem]").text()).toContain(
      "xray.problems.failed",
    );

    state.refuseXray = undefined;
    await wrapper.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(asks()).toHaveLength(2);
    expect(wrapper.find("[data-xray-problem]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-room]").exists()).toBe(true);
  });
});
