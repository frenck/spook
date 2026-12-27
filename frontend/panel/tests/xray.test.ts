/** The X-ray page: the whole home, followed live, behind both its doors. */
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import {
  enableAutoUnmount,
  flushPromises,
  type VueWrapper,
} from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import XrayPicture from "../src/components/xray/XrayPicture.vue";
import { RETRY_AFTER } from "../src/composables/rules";
import {
  expectKeysFromTheFrame,
  expectPanEndsOverTheFrame,
} from "./xray-frame-checks";
import {
  homeAssistant,
  mountPanel,
  problemsAnswer,
  xrayOverview,
} from "./home-assistant";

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

/** A home of two floors: a kitchen downstairs, a bedroom upstairs. */
const twoFloors = (): XrayOverview =>
  xrayOverview({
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
        areas: ["kitchen"],
      },
    ],
    areas: [
      {
        id: "bedroom",
        name: "Bedroom",
        floor: "up",
        icon: "mdi:bed",
        outside: false,
        outside_from: null,
        devices: ["lamp", "sensor"],
      },
      {
        id: "kitchen",
        name: "Kitchen",
        floor: "down",
        icon: "mdi:stove",
        outside: false,
        outside_from: null,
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
  it("is a tab, right after Repairs", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/");

    const tabs = wrapper.findAll("[role=tab]").map((tab) => tab.text());
    const repairs = tabs.findIndex((tab) => tab.includes("shell.tabs.repairs"));
    expect(tabs[repairs + 1]).toContain("shell.tabs.xray");
  });

  it("gives the page all the room under the tabs, without the greeting", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper } = await mountPanel(hass, "/xray");

    expect(wrapper.text()).not.toContain("shell.greeting");
    expect(wrapper.find("[role=tablist]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-page]").exists()).toBe(true);
  });

  it("stays on the tabs with the keyboard, into X-ray and out again", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper, router } = await mountPanel(
      hass,
      "/repairs/findings?view=room",
    );
    const tab = (name: string) =>
      wrapper
        .findAll<HTMLElement>("[role=tab]")
        .find((each) => each.text().includes(`shell.tabs.${name}`))!.element;

    const settled = async () => {
      await vi.dynamicImportSettled();
      await flushPromises();
    };

    // An arrow key moves the focus to the next tab, which selects it.
    tab("xray").focus();
    await settled();

    expect(router.currentRoute.value.path).toBe("/xray");
    expect(document.activeElement).toBe(tab("xray"));

    tab("repairs").focus();
    await settled();

    expect(router.currentRoute.value.path).toBe("/repairs/findings");
    expect(document.activeElement).toBe(tab("repairs"));
  });

  it("keeps the X-ray tab selected inside a room", async () => {
    const { hass } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/xray/area/kitchen");

    const selected = wrapper.find("[role=tab][aria-selected=true]");
    expect(selected.text()).toContain("shell.tabs.xray");
  });
});

describe("the picture", () => {
  it("wraps a long room name on its tile, never cut with an ellipsis", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper } = await mountPanel(hass, "/xray");

    for (const area of wrapper.findAll("[data-xray-area]")) {
      expect(area.find(".truncate").exists()).toBe(false);
      expect(area.find("[data-xray-tile-name]").classes()).toContain(
        "break-words",
      );
    }
  });

  it("draws every area as a link with a whole sentence, and steps inside", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper, router } = await mountPanel(hass, "/xray");

    const areas = wrapper.findAll("[data-xray-area]");
    expect(areas).toHaveLength(2);
    const bedroom = areas.find((area) =>
      area.attributes("href")?.endsWith("/xray/area/bedroom"),
    );
    // With its floor: the floor names beside the house are for the eye.
    expect(bedroom?.attributes("aria-label")).toContain(
      'xray.area.label_on_floor {"area":"Bedroom","floor":"First floor","count":2}',
    );
    // All that needs a look, in the same sentence, the worst first. The
    // tile itself only has room to say the first.
    const label = bedroom!.attributes("aria-label")!;
    const unreachable = label.indexOf(
      'xray.area.unreachable_one {"device":"Ceiling light"}',
    );
    const low = label.indexOf(
      'xray.area.low_one {"device":"Plant sensor","level":8}',
    );
    expect(unreachable).toBeGreaterThan(0);
    expect(low).toBeGreaterThan(unreachable);
    expect(bedroom?.find(".xray-say").text()).not.toContain("low_one");
    // Dragged, it pans: the browser does not drag the link away.
    expect(bedroom?.attributes("draggable")).toBe("false");

    await bedroom!.trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/xray/area/bedroom");
    expect(wrapper.find("[data-xray-area]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-page]").exists()).toBe(true);
  });

  it("names a floor without areas", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    state.xray.floors.push({
      id: "cellar",
      name: "Cellar",
      level: -1,
      icon: null,
      outside: false,
      position: 2,
      areas: [],
    });
    const { wrapper } = await mountPanel(hass, "/xray");

    expect(wrapper.find("[data-xray-world] .sr-only").text()).toContain(
      'xray.empty_floor_named {"floor":"Cellar"}',
    );
  });

  it("wraps what a tile says, and lays the house out again around it once", async () => {
    // Happy DOM lays nothing out: what a tile says gets a height, and the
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
    const WRAPPED = 90;
    // An own getter on HTMLElement, put back as it was after: Happy DOM
    // keeps its own on a prototype further up.
    const prototype = HTMLElement.prototype;
    const own = Object.getOwnPropertyDescriptor(prototype, "offsetHeight");
    Object.defineProperty(prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.matches("[data-xray-say]") ? WRAPPED : 0;
      },
    });

    try {
      const { hass, state } = homeAssistant();
      state.xray = twoFloors();
      const { wrapper } = await mountPanel(hass, "/xray");

      const box = (id: string) => {
        const style = wrapper
          .find(`[data-xray-area][href$="/xray/area/${id}"]`)
          .attributes("style")!;
        return {
          top: Number.parseFloat(style.match(/top: ([\d.]+)px/)![1]!),
          height: Number.parseFloat(style.match(/height: ([\d.]+)px/)![1]!),
        };
      };
      const fire = async () => {
        for (const observer of observers) {
          observer();
        }
        await flushPromises();
      };
      const bedroom = box("bedroom");
      const kitchen = box("kitchen");

      await fire();

      // The bedroom says its sentence on more lines than the guess, so its
      // tile grows, and the floor under it moves down.
      expect(box("bedroom").height).toBeGreaterThan(bedroom.height);
      expect(box("kitchen").top).toBeGreaterThan(kitchen.top);
      const picture = wrapper.findComponent(XrayPicture);
      expect(picture.emitted("update:said")).toHaveLength(1);

      // Laid out again, the sentence wraps at the same width: measured
      // again, nothing changes, and the house is not laid out once more.
      const grown = [box("bedroom"), box("kitchen")];
      await fire();
      expect([box("bedroom"), box("kitchen")]).toEqual(grown);
      expect(picture.emitted("update:said")).toHaveLength(1);
    } finally {
      if (own) {
        Object.defineProperty(prototype, "offsetHeight", own);
      } else {
        delete (prototype as unknown as Record<string, unknown>).offsetHeight;
      }
      vi.unstubAllGlobals();
    }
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
    expect(corner.attributes("draggable")).toBe("false");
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

  it("leads every count worth a look to what it counts", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    state.xray.devices.find((each) => each.id === "fridge")!.state = "disabled";
    // What Problems finds agrees with the side: one device not reachable,
    // so the filter the link asks for has something to show.
    state.xrayProblems = problemsAnswer({
      counts: {
        devices: 1,
        unreachable: 1,
        low: 0,
        repairs: 0,
        not_in_house: 0,
      },
    });
    const { wrapper, router } = await mountPanel(hass, "/xray");

    const linkOf = (key: string) => wrapper.find(`[data-xray-look="${key}"] a`);
    // Where it goes, and what it is called: its title, then where.
    const expected = {
      unreachable: [
        "/xray?lens=problems&filter=unreachable",
        'xray.side.unreachable_link {"count":1}',
      ],
      low: ["/xray?lens=problems&filter=low", 'xray.side.low_link {"count":1}'],
      off: ["/xray?view=list&mark=off", 'xray.side.off_link {"count":1}'],
    };
    for (const [key, [path, label]] of Object.entries(expected)) {
      const link = linkOf(key);
      expect(link.attributes("href"), key).toBe(path);
      expect(link.attributes("aria-label"), key).toBe(
        `<component.spook.config_panel.${label}>`,
      );
      // What the row says under its title is still heard, as its description.
      const described = link.attributes("aria-describedby");
      expect(link.find(`[id="${described}"]`).exists(), key).toBe(true);
    }
    expect(linkOf("no_room").attributes("href")).toBe("/xray/no-room");

    await linkOf("unreachable").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({
      lens: "problems",
      filter: "unreachable",
    });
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

/**
 * A large home: three floors of eight rooms, four things in each, a garden
 * and a shed on no floor, and a hub in no room.
 */
const threeFloors = (): XrayOverview => {
  const floors = ["attic", "first", "ground"];
  const rooms = floors.flatMap((floor) =>
    Array.from({ length: 8 }, (_, index) => ({
      id: `${floor}-${index}`,
      name: `Room ${index + 1} ${floor}`,
      floor: floor as string | null,
      icon: null,
      outside: false,
      outside_from: null,
      devices: Array.from(
        { length: 4 },
        (_, thing) => `${floor}-${index}-${thing}`,
      ),
    })),
  );
  const outside = ["garden", "shed"].map((id) => ({
    id,
    name: id,
    floor: null,
    icon: null,
    outside: false,
    outside_from: null,
    devices: [`${id}-0`],
  }));
  const areas = [...rooms, ...outside];
  const devices = areas.flatMap((area) =>
    area.devices.map((id, index) =>
      device(id, index === 0 ? { state: "unavailable" } : {}),
    ),
  );
  return xrayOverview({
    floors: floors.map((id, level) => ({
      id,
      name: id,
      level: 2 - level,
      icon: null,
      outside: false,
      position: level,
      areas: rooms.filter((room) => room.floor === id).map((room) => room.id),
    })),
    areas,
    devices: [...devices, device("stick", { kind: "hub" })],
    no_room: ["stick"],
    counts: {
      floors: 3,
      areas: areas.length,
      devices: devices.length + 1,
      things: devices.length + 1,
      entities: devices.length,
      hubs: 1,
      no_room: 1,
      services: 0,
      unavailable: areas.length,
      disabled: 0,
    },
  });
};

/** The whole home on a phone's pane: Happy DOM measures nothing itself. */
const onAPhone = async (overview: XrayOverview, height = 600) => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(358);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
    height,
  );
  const { hass, state } = homeAssistant();
  state.xray = overview;
  const mounted = await mountPanel(hass, "/xray");
  await flushPromises();
  vi.restoreAllMocks();
  return mounted;
};

/** Where the picture ends: the box runs on to the frame, the cut does not. */
const cutOf = (wrapper: VueWrapper) =>
  Number.parseFloat(
    (wrapper.find("[data-xray-cut]").element as HTMLElement).style.height,
  );

const transformOf = (element: Element) => {
  const transform = (element as HTMLElement).style.transform;
  const [, x, y, scale] = transform
    .match(/translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([\d.]+)\)/)!
    .map(Number);
  return { x: x!, y: y!, scale: scale! };
};

describe("the whole home at rest", () => {
  it("is laid out as wide as the pane, so it reads down, never across", async () => {
    const { wrapper } = await onAPhone(threeFloors());

    const canvas = wrapper.find(".xray-canvas");
    expect(canvas.attributes("data-readable")).toBe("");
    const world = wrapper.find("[data-xray-world]").element as HTMLElement;
    expect(Number.parseFloat(world.style.width)).toBeLessThanOrEqual(358);
    // Never smaller than life: the smallest text stays 12 pixels.
    expect(transformOf(world).scale).toBe(1);
    expect(wrapper.find("[data-xray-picture-more-below]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-picture-more-right]").exists()).toBe(false);
  });

  it("cuts the picture, not the box: the frame stays at the bottom", async () => {
    const { wrapper } = await onAPhone(threeFloors());

    // The box runs on to the frame under it, whatever the cut.
    const canvas = wrapper.find(".xray-canvas").element as HTMLElement;
    expect(canvas.style.height).toBe("");
    expect(canvas.style.flex).toBe("");
    // Never shorter than the least room the pane keeps for it (360), like
    // on a phone on its side: the cut is in it, and would be clipped.
    expect(canvas.style.minHeight).toBe("");
    expect(canvas.classList).toContain("min-h-90");
    // The cut is a layer in it, with no edge of its own: under it, the
    // same canvas goes on.
    const cut = wrapper.find("[data-xray-cut]");
    expect(cutOf(wrapper)).toBeGreaterThan(0);
    expect(cutOf(wrapper)).toBeLessThan(600);
    expect(cut.classes()).toContain("overflow-hidden");
    expect(cut.attributes("class")).not.toMatch(/border|bg-|shadow/);
    expect(cut.find("[data-xray-world]").exists()).toBe(true);
  });

  it("cuts the picture under a whole row, never through a room", async () => {
    const { wrapper } = await onAPhone(threeFloors());

    const height = cutOf(wrapper);
    const { y, scale } = transformOf(wrapper.find("[data-xray-world]").element);
    const tiles = wrapper.findAll("[data-xray-area]").map((tile) => {
      const style = tile.attributes("style")!;
      const top = Number.parseFloat(style.match(/top: ([\d.]+)px/)![1]!);
      const tall = Number.parseFloat(style.match(/height: ([\d.]+)px/)![1]!);
      return { top: y + top * scale, bottom: y + (top + tall) * scale };
    });
    const seen = tiles.filter((tile) => tile.top < height);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.length).toBeLessThan(tiles.length);
    for (const tile of seen) {
      expect(tile.bottom).toBeLessThanOrEqual(height);
    }
    // Every room has a device that is not reachable: the flags over the
    // next room stay out of the cut too, 9 pixels over its top.
    const next = tiles.find((tile) => tile.top >= height)!;
    expect(next.top - 9 * scale).toBeGreaterThanOrEqual(height);
  });

  it("says how much is below in a button the keyboard reaches, and goes there", async () => {
    const { wrapper } = await onAPhone(threeFloors());

    const more = wrapper.find("[data-xray-picture-more-below]");
    expect(more.element.tagName).toBe("BUTTON");
    expect(more.attributes("tabindex")).toBeUndefined();
    expect(more.text()).toMatch(/xray\.look\.more_below \{"count":\d+\}/);
    const world = wrapper.find("[data-xray-world]").element;
    const before = transformOf(world).y;
    await more.trigger("click");
    await flushPromises();
    expect(transformOf(world).y).toBeLessThan(before);
  });

  it("keeps the legend and More below off the picture, in a frame of their own", async () => {
    const { wrapper } = await onAPhone(threeFloors());

    const frame = wrapper.find("[data-xray-rooms-frame]");
    expect(frame.exists()).toBe(true);
    expect(frame.element.closest(".xray-canvas")).toBeNull();
    expect(frame.find("[data-xray-picture-more-below]").exists()).toBe(true);
    const legend = frame.find("[data-xray-legend]");
    expect(legend.exists()).toBe(true);
    expect(wrapper.find(".xray-canvas [data-xray-legend]").exists()).toBe(
      false,
    );
    // On a phone, only the names of the marks: what only explains goes.
    const explains = legend.findAll("[data-xray-legend-text]");
    expect(explains).toHaveLength(1);
    expect(explains[0]!.classes()).toContain("max-sm:hidden");
    // The picture grows with its frame on a short phone.
    expect(frame.element.parentElement!.classList).toContain("min-h-[85dvh]");
  });

  it("passes the keyboard and a pan let go of over the frame on to the house", async () => {
    const { wrapper } = await onAPhone(threeFloors());

    await expectKeysFromTheFrame(wrapper, "[data-xray-rooms-frame]");
    await expectPanEndsOverTheFrame(wrapper, "[data-xray-rooms-frame]");
  });

  it("lays the frame out as one row that wraps, at every width", async () => {
    const { wrapper } = await onAPhone(threeFloors());

    // More below, the legend and the zoom share a row while they fit, and
    // take a second one by themselves when they do not: a wrap, never a
    // breakpoint, so a longer language or More to the right finds its way.
    const frame = wrapper.find("[data-xray-rooms-frame]");
    expect(frame.classes()).toContain("flex");
    const row = frame.find("[data-xray-picture-more-below]").element
      .parentElement!;
    expect(row.parentElement).toBe(frame.element);
    expect([...row.classList]).toEqual(
      expect.arrayContaining(["flex", "flex-wrap", "flex-1"]),
    );
    for (const box of [frame.element, row]) {
      expect(
        [...box.classList].filter((name) => /^(sm|md|lg|xl):/.test(name)),
      ).toEqual([]);
    }
  });

  it("puts no crumb on the whole home, only a heading a screen reader hears", async () => {
    const { wrapper } = await onAPhone(twoFloors());

    // One step says nothing the lenses do not: no chip, so the bar keeps
    // its row and the picture its height.
    const over = wrapper.find("[data-xray-over]");
    expect(over.find(".xray-float [data-xray-whole-home]").exists()).toBe(
      false,
    );
    for (const chip of over.findAll(".xray-float")) {
      expect(chip.text()).not.toContain("xray.whole_home");
    }

    // Where you are, still said: once, as a heading, before the lenses.
    const headings = wrapper
      .findAll("[data-xray-whole-home]")
      .filter((heading) => !heading.element.closest("[inert]"));
    expect(headings).toHaveLength(1);
    expect(headings[0]!.element.tagName).toBe("H2");
    expect(headings[0]!.classes()).toContain("sr-only");
    expect(headings[0]!.text()).toContain("xray.whole_home");
  });

  it("draws a home of one floor as the house the other lenses draw", async () => {
    const overview = twoFloors();
    overview.floors = overview.floors.slice(0, 1);
    overview.areas = overview.areas.map((area) => ({ ...area, floor: "up" }));
    overview.floors[0]!.areas = overview.areas.map((area) => area.id);
    const { wrapper } = await onAPhone(overview);

    expect(wrapper.find("[data-xray-world]").attributes("data-shape")).toBe(
      "house",
    );
  });
});

/** Every room where it is on the screen, from its place and the transform. */
const roomsOnScreen = (wrapper: VueWrapper) => {
  const { x, y, scale } = transformOf(
    wrapper.find("[data-xray-world]").element,
  );
  return wrapper.findAll("[data-xray-area]").map((tile) => {
    const style = (tile.element as HTMLElement).style;
    const left = Number.parseFloat(style.left);
    const top = Number.parseFloat(style.top);
    const width = Number.parseFloat(style.width);
    const height = Number.parseFloat(style.height);
    return {
      element: tile.element as HTMLElement,
      left: x + left * scale,
      top: y + top * scale,
      width: width * scale,
      height: height * scale,
      bottom: y + (top + height) * scale,
    };
  });
};

/** Happy DOM lays nothing out: a room is where its place and the transform say. */
const placeOnScreen = (wrapper: VueWrapper) => {
  const world = wrapper.find("[data-xray-world]").element as HTMLElement;
  const { x, y, scale } = transformOf(world);
  const width = Number.parseFloat(world.style.width) * scale;
  const height = Number.parseFloat(world.style.height) * scale;
  world.getBoundingClientRect = () =>
    ({ left: x, top: y, width, height }) as DOMRect;
  for (const room of roomsOnScreen(wrapper)) {
    room.element.getBoundingClientRect = () =>
      ({
        left: room.left,
        top: room.top,
        right: room.left + room.width,
        bottom: room.bottom,
        width: room.width,
        height: room.height,
        x: room.left,
        y: room.top,
      }) as DOMRect;
  }
};

describe("the whole home, moved", () => {
  /** How many rooms, and No room yet, end under the picture. */
  const endBelow = (wrapper: VueWrapper) => {
    const corner = wrapper.find("[data-xray-corner]").element as HTMLElement;
    const { y, scale } = transformOf(wrapper.find("[data-xray-world]").element);
    const cornerEnds =
      y +
      (Number.parseFloat(corner.style.top) +
        Number.parseFloat(corner.style.height)) *
        scale;
    return [
      ...roomsOnScreen(wrapper).map((room) => room.bottom),
      cornerEnds,
    ].filter((bottom) => bottom > cutOf(wrapper) + 0.5).length;
  };
  const moreOf = (wrapper: VueWrapper) =>
    wrapper.find("[data-xray-picture-more-below]");

  it.each([
    ["the wheel", new WheelEvent("wheel", { deltaY: 40 }), -40],
    ["the keyboard", new KeyboardEvent("keydown", { key: "ArrowDown" }), -60],
  ])(
    "runs on to the frame after %s, without a jump",
    async (_name, event, by) => {
      const { wrapper } = await onAPhone(threeFloors());
      const canvas = wrapper.find(".xray-canvas").element as HTMLElement;
      const world = wrapper.find("[data-xray-world]").element;
      const rest = transformOf(world);
      const cut = cutOf(wrapper);
      expect(cut).toBeLessThan(600);

      canvas.dispatchEvent(event);
      await flushPromises();

      // Only what the hand asked for: filling in moves nothing.
      expect(transformOf(world)).toEqual({ ...rest, y: rest.y + by });
      expect(cutOf(wrapper)).toBe(600);
      expect(moreOf(wrapper).text()).toContain(
        `{"count":${endBelow(wrapper)}}`,
      );

      // Fit takes it back to where it rests, cut clean again.
      await wrapper.find("[data-xray-frame-fit]").trigger("click");
      await flushPromises();
      expect(transformOf(world)).toEqual(rest);
      expect(cutOf(wrapper)).toBe(cut);
    },
  );

  it("shows the next row whole on every More below, to the last", async () => {
    const { wrapper } = await onAPhone(threeFloors());
    let left = endBelow(wrapper);
    expect(left).toBeGreaterThan(0);

    while (left > 0) {
      expect(moreOf(wrapper).text()).toContain(`{"count":${left}}`);
      await moreOf(wrapper).trigger("click");
      await flushPromises();

      expect(cutOf(wrapper)).toBe(600);
      const now = endBelow(wrapper);
      expect(now).toBeLessThan(left);
      left = now;
    }
    expect(moreOf(wrapper).exists()).toBe(false);
  });
});

describe("the whole home on request", () => {
  it("shows whole on Fit, with all the room, and the next Fit takes it back", async () => {
    // A tall phone: 26 rooms, one under the other, fit at the smallest zoom.
    const { wrapper } = await onAPhone(threeFloors(), 1000);
    const canvas = wrapper.find(".xray-canvas").element as HTMLElement;
    const world = wrapper.find("[data-xray-world]").element;
    const fit = wrapper.find("[data-xray-frame-fit]");
    const status = wrapper.find("[data-xray-frame-status]");
    const rest = transformOf(world);
    const cut = cutOf(wrapper);

    // Readable at rest: nothing said yet, Fit says what it will do.
    expect(fit.attributes("aria-label")).toContain("xray.picture.show_whole");
    expect(fit.attributes("aria-pressed")).toBeUndefined();
    expect(status.attributes("role")).toBe("status");
    expect(status.text()).toBe("");

    await fit.trigger("click");
    await flushPromises();

    // Whole: smaller, never cut, every room in view, nothing more to see.
    const whole = transformOf(world);
    expect(whole.scale).toBeLessThan(rest.scale);
    const room = cutOf(wrapper);
    expect(room).toBeGreaterThanOrEqual(cut);
    for (const shown of roomsOnScreen(wrapper)) {
      expect(shown.top).toBeGreaterThanOrEqual(0);
      expect(shown.bottom).toBeLessThanOrEqual(room);
    }
    expect(wrapper.find("[data-xray-picture-more-below]").exists()).toBe(false);
    expect(fit.attributes("aria-label")).toContain(
      "xray.picture.back_to_readable",
    );
    expect(status.text()).toContain("xray.picture.shown_whole");

    // Moved, it keeps its room, the cut the whole box: Fit shows it whole
    // again first, and only then goes back.
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "+" }));
    await flushPromises();
    expect(cutOf(wrapper)).toBe(room);
    expect(canvas.style.height).toBe("");
    expect(fit.attributes("aria-label")).toContain("xray.picture.show_whole");
    // Said again on the next press: the same words would be silent.
    expect(status.text()).toBe("");
    await fit.trigger("click");
    await flushPromises();
    expect(transformOf(world)).toEqual(whole);
    expect(status.text()).toContain("xray.picture.shown_whole");
    expect(fit.attributes("aria-label")).toContain(
      "xray.picture.back_to_readable",
    );

    // And back: readable and cut again, the 0 key like the button.
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "0" }));
    await flushPromises();
    expect(transformOf(world)).toEqual(rest);
    expect(cutOf(wrapper)).toBe(cut);
    expect(status.text()).toContain("xray.picture.shown_readable");
    expect(fit.attributes("aria-label")).toContain("xray.picture.show_whole");
  });

  it("goes back to where it opened for a home that does not show whole at the smallest zoom", async () => {
    // 26 rooms on a short phone: whole, they would need less than that.
    const { wrapper } = await onAPhone(threeFloors());
    const fit = wrapper.find("[data-xray-frame-fit]");

    // Fit only goes back to where the picture opened: it says so.
    expect(fit.attributes("aria-label")).toContain(
      "xray.picture.back_to_start",
    );
  });

  it("only fits a home that shows whole at rest already", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(900);
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    const { wrapper } = await mountPanel(hass, "/xray");
    await flushPromises();
    vi.restoreAllMocks();
    const world = wrapper.find("[data-xray-world]").element;
    const rest = transformOf(world);
    const fit = wrapper.find("[data-xray-frame-fit]");

    expect(fit.attributes("aria-label")).toContain("xray.picture.fit");
    await fit.trigger("click");
    await flushPromises();
    expect(transformOf(world)).toEqual(rest);
    expect(wrapper.find("[data-xray-frame-status]").text()).toBe("");
  });
});

describe("tabbing to a room under the cut", () => {
  it("pans the picture to its row and never scrolls the box", async () => {
    const { wrapper } = await onAPhone(threeFloors());
    const canvas = wrapper.find(".xray-canvas").element as HTMLElement;
    const height = cutOf(wrapper);
    placeOnScreen(wrapper);
    const under = roomsOnScreen(wrapper).find((room) => room.top >= height)!;

    // What the browser does to a box that hides what overflows: the box,
    // and the cut in it.
    const cut = wrapper.find("[data-xray-cut]").element as HTMLElement;
    under.element.focus();
    canvas.scrollTop = 200;
    canvas.dispatchEvent(new Event("scroll"));
    cut.scrollTop = 200;
    cut.dispatchEvent(new Event("scroll"));
    under.element.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await flushPromises();

    expect(canvas.scrollTop).toBe(0);
    expect(cut.scrollTop).toBe(0);
    const shown = roomsOnScreen(wrapper).find(
      (room) => room.element === under.element,
    )!;
    expect(shown.top).toBeGreaterThanOrEqual(0);
    // Moved, the picture has all the room: the room is whole in that.
    expect(cutOf(wrapper)).toBe(600);
    expect(shown.bottom).toBeLessThanOrEqual(600);
    // Where More below would have taken it: the same pan.
    expect(wrapper.find("[data-xray-picture-more-below]").exists()).toBe(true);
  });

  it("moves nothing for a press, so the select lands on the room", async () => {
    const { wrapper, router } = await onAPhone(threeFloors());
    const world = wrapper.find("[data-xray-world]").element;
    const height = cutOf(wrapper);
    placeOnScreen(wrapper);
    const half = roomsOnScreen(wrapper).find((room) => room.top >= height)!;
    const before = transformOf(world);

    // A pointer focuses on its press: not :focus-visible.
    const matches = half.element.matches.bind(half.element);
    vi.spyOn(half.element, "matches").mockImplementation((selector: string) =>
      selector === ":focus-visible" ? false : matches(selector),
    );
    half.element.focus();
    half.element.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await flushPromises();

    expect(transformOf(world)).toEqual(before);
    half.element.click();
    await flushPromises();
    expect(router.currentRoute.value.path).toMatch(/^\/xray\/area\//);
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

describe("trying again after a read that failed", () => {
  it("offers no button while Spook is on its way back by itself", async () => {
    const { hass, state } = homeAssistant();
    state.refuseXraySubscribe = { code: "not_loaded", message: "Not now" };
    const { wrapper } = await mountPanel(hass, "/xray");

    expect(wrapper.find("[data-xray-problem]").text()).toContain(
      "xray.problems.not_loaded",
    );
    expect(wrapper.find("[data-xray-retry]").exists()).toBe(false);
  });

  it("draws the home once trying again works", async () => {
    const { hass, state, callWS, followsXray } = homeAssistant();
    state.xray = twoFloors();
    state.refuseXray = { code: "unknown_error", message: "No" };
    const { wrapper } = await mountPanel(hass, "/xray");

    // Nothing follows the home after this: a tick cannot try again.
    expect(followsXray()).toBe(false);

    // The answer waits until let through, to see the button while busy.
    let answer = () => {};
    const waiting = new Promise<void>((resolve) => (answer = resolve));
    const faked = callWS.getMockImplementation()!;
    callWS.mockImplementation((async (message: Record<string, unknown>) => {
      if (message.type === "spook/xray/overview") {
        await waiting;
      }
      return faked(message);
    }) as typeof faked);

    state.refuseXray = undefined;
    const button = wrapper.find("[data-xray-retry]");
    expect(button.text()).toContain("xray.try_again");
    (button.element as HTMLElement).focus();
    await button.trigger("click");
    await flushPromises();

    // Busy until it answers, and a second press asks nothing more. It stays
    // focusable: a disabled button would drop the focus.
    expect(button.attributes("aria-disabled")).toBe("true");
    expect(button.attributes("disabled")).toBeUndefined();
    expect(document.activeElement).toBe(button.element);
    await button.trigger("click");
    await flushPromises();
    expect(overviewAsks(callWS)).toBe(2);

    answer();
    await flushPromises();

    expect(overviewAsks(callWS)).toBe(2);
    expect(wrapper.find("[data-xray-problem]").exists()).toBe(false);
    expect(wrapper.findAll("[data-xray-area]")).toHaveLength(2);
    expect(followsXray()).toBe(true);

    // The focus goes to the picture, not to nothing.
    expect(document.activeElement?.getAttribute("aria-label")).toContain(
      "xray.picture.label",
    );
  });

  it("keeps the focus when trying again finds Spook gone, and hands it on once back", async () => {
    vi.useFakeTimers();
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    state.refuseXray = { code: "unknown_error", message: "No" };
    const { wrapper } = await mountPanel(hass, "/xray");

    state.refuseXray = undefined;
    state.refuseXraySubscribe = { code: "not_loaded", message: "Not now" };
    const button = wrapper.find("[data-xray-retry]");
    (button.element as HTMLElement).focus();
    await button.trigger("click");
    await flushPromises();

    // The button went with the failure, the focus stays with what it says.
    expect(wrapper.find("[data-xray-retry]").exists()).toBe(false);
    expect(document.activeElement).toBe(
      wrapper.find("[data-xray-problem] [role=status]").element,
    );

    state.refuseXraySubscribe = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(wrapper.findAll("[data-xray-area]")).toHaveLength(2);
    expect(document.activeElement?.getAttribute("aria-label")).toContain(
      "xray.picture.label",
    );
  });

  it("keeps saying so when trying again fails too, ready for another try", async () => {
    const { hass, state, callWS } = homeAssistant();
    state.refuseXray = { code: "unknown_error", message: "No" };
    const { wrapper } = await mountPanel(hass, "/xray");
    const said = wrapper.find("[data-xray-problem] [role=status] p").element;

    await wrapper.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(overviewAsks(callWS)).toBe(2);
    // The same words, drawn anew in the live region: heard again.
    const saidAgain = wrapper.find("[data-xray-problem] [role=status] p");
    expect(saidAgain.text()).toContain("xray.problems.failed");
    expect(saidAgain.element).not.toBe(said);
    const button = wrapper.find("[data-xray-retry]");
    expect(button.attributes("aria-disabled")).toBe("false");

    await button.trigger("click");
    await flushPromises();
    expect(overviewAsks(callWS)).toBe(3);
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
  it("names the button that opens the sidebar, also before Spook's strings are in", async () => {
    const { hass, state } = homeAssistant();
    state.xray = twoFloors();
    hass.loadBackendTranslation = vi.fn(() => new Promise<never>(() => {}));
    const { wrapper } = await mountPanel(hass, "/xray", "xray", true);

    const menu = wrapper.find("[data-xray-bar] button");
    // Home Assistant's own name for it, until Spook's is there.
    expect(menu.attributes("aria-label")).toBe("<ui.sidebar.sidebar_toggle>");
  });
});
