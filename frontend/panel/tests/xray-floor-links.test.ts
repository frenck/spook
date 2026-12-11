/**
 * The names of floors: a way to that floor for a lens with a floor page,
 * only a name for the others. And the floor page itself, for a lens
 * without one.
 */
import ui from "@nuxt/ui/vue-plugin";
import type {
  XrayFocus,
  XrayRealLink,
} from "@spook/shared/websocket/xray-focus";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { shallowRef } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import XrayFocusBar from "../src/components/xray/XrayFocusBar.vue";
import XrayRoomWhere from "../src/components/xray/XrayRoomWhere.vue";
import {
  FLOOR_FALLBACK,
  LENSES,
  floorLens,
  floorTo,
  type XrayLens,
} from "../src/composables/xray-lens";
import { HASS } from "../src/hass";
import { routes } from "../src/routes";
import { homeAssistant, mountPanel, xrayOverview } from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
});
enableAutoUnmount(afterEach);

const ALL = LENSES.map((item) => item.lens);
const WITH_FLOOR_PAGE = LENSES.filter((item) => item.floor).map(
  (item) => item.lens,
);

/** Rooms is X-ray without a lens in the address, on a floor too. */
const lensPart = (lens: XrayLens) => (lens === "rooms" ? "" : `&lens=${lens}`);

describe("the lenses with a floor page", () => {
  it("is every lens but Problems, for now", () => {
    // Problems gets its own later: this test says when it did.
    expect(WITH_FLOOR_PAGE).toEqual([
      "rooms",
      "who_uses",
      "connections",
      "energy",
    ]);
    expect(FLOOR_FALLBACK).toBe("rooms");
  });

  it.each(ALL)(
    "shows a floor asked through %s through the right lens",
    (lens) => {
      expect(floorLens(lens)).toBe(
        WITH_FLOOR_PAGE.includes(lens) ? lens : FLOOR_FALLBACK,
      );
    },
  );

  it("shows a floor through the fallback without a lens, or with one that is none", () => {
    expect(floorLens(undefined)).toBe(FLOOR_FALLBACK);
    expect(floorLens("nope")).toBe(FLOOR_FALLBACK);
    expect(floorLens(["connections"])).toBe(FLOOR_FALLBACK);
  });
});

describe("where the name of a floor leads", () => {
  const query = { view: "list", lens: "rooms", energy: "today", other: "x" };

  it.each(ALL)("leads through %s only when it has a floor page", (lens) => {
    const to = floorTo({ id: "down" }, lens, query);

    if (WITH_FLOOR_PAGE.includes(lens)) {
      // The lens the page shows, not the one in the address, and what the
      // way back keeps.
      expect(to).toEqual({
        path: "/xray/floor/down",
        query:
          lens === "rooms"
            ? { view: "list", energy: "today" }
            : { view: "list", lens, energy: "today" },
      });
    } else {
      expect(to).toBeUndefined();
    }
  });

  it("puts the ID of a floor in the address as one piece", () => {
    expect(floorTo({ id: "up/stairs" }, "connections", {})).toEqual({
      path: "/xray/floor/up%2Fstairs",
      query: { lens: "connections" },
    });
  });
});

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

/** Downstairs a coordinator and a plug, upstairs a lamp behind the plug. */
const house = () => {
  const fake = homeAssistant();
  fake.state.xray = xrayOverview({
    floors: [
      {
        id: "up",
        name: "First floor",
        level: 1,
        icon: null,
        outside: false,
        areas: ["bedroom"],
      },
      {
        id: "down",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        areas: ["hallway"],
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
        devices: ["coordinator", "plug"],
      },
    ],
    devices: [
      device("coordinator", { name: "Coordinator", kind: "hub" }),
      device("plug", { name: "Hallway plug" }),
      device("lamp", { name: "Lamp" }),
    ],
    counts: {
      floors: 2,
      areas: 2,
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
      link("plug", "coordinator", { to_home: true, behind: ["plug", "lamp"] }),
      link("lamp", "plug", { behind: ["lamp"] }),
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

describe("the names of floors on the whole home", () => {
  // Energy draws its rails the same way, from the same picture.
  it.each(["rooms", "who_uses", "problems", "connections"] as XrayLens[])(
    "lead to the floor through %s only when it has a floor page",
    async (lens) => {
      const { hass } = house();
      const { wrapper } = await mountPanel(
        hass,
        `/xray?view=picture&lens=${lens}`,
      );

      const link = wrapper.find("[data-xray-floor-link=down]");
      if (WITH_FLOOR_PAGE.includes(lens)) {
        expect(link.attributes("href")).toBe(
          `/xray/floor/down?view=picture${lensPart(lens)}`,
        );
        // A screen reader hears where it leads, in the words of the lens.
        expect(link.attributes("aria-label")).toContain(
          {
            rooms: "xray.floor.open",
            who_uses: "xray.uses.floor.open",
          }[lens as string] ?? "xray.connections.floor.open",
        );
      } else {
        expect(link.exists()).toBe(false);
      }
    },
  );
});

describe("a floor asked through a lens without a floor page", () => {
  // Problems lands on Rooms until it has a floor page of its own: that
  // change moves it to the lenses that stay as they are, below.
  it.each([
    ["problems", "/xray/floor/down?view=picture&lens=problems"],
    ["a lens that is none", "/xray/floor/down?view=picture&lens=nope"],
    ["Rooms by its name", "/xray/floor/down?view=picture&lens=rooms"],
  ])("lands on Rooms, and says so, for %s", async (_lens, path) => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(hass, path);
    await flushPromises();

    // Rooms, without a lens in the address.
    expect(router.currentRoute.value.query).not.toHaveProperty("lens");
    expect(wrapper.find("[data-xray-rooms-frame]").exists()).toBe(true);
    // Nothing else in the address changes: the view, and what Energy looks at.
    const asked = new URLSearchParams(path.split("?")[1]);
    for (const [key, value] of asked) {
      if (key !== "lens") {
        expect(router.currentRoute.value.query[key]).toBe(value);
      }
    }
    const lit = wrapper.find("[data-xray-lens][aria-current=page]");
    expect(lit.attributes("data-xray-lens")).toBe(FLOOR_FALLBACK);
  });

  it("puts the address right in place: back skips the one it corrected", async () => {
    const { hass } = house();
    const { router } = await mountPanel(hass, "/xray?view=picture");
    await router.push("/xray/floor/down?view=picture&lens=problems");
    await flushPromises();

    router.back();
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe("/xray?view=picture");
  });

  it.each([
    "/xray/floor/down?view=picture",
    "/xray/floor/down?view=picture&lens=connections",
    "/xray/floor/down?view=picture&lens=energy&energy=today",
    "/xray/floor/down?view=picture&lens=who_uses",
  ])("stays as it is through a lens with one: %s", async (path) => {
    const { hass } = house();
    const { router } = await mountPanel(hass, path);
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe(path);
  });
});

describe("the lenses on a floor through Connections", () => {
  it("stays on the floor for the lenses with a floor page, and leaves for Problems", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture&lens=connections",
    );
    await flushPromises();

    const lens = (name: string) =>
      wrapper.find(`[data-xray-lens=${name}]`).attributes("href");
    expect(lens("energy")).toBe("/xray/floor/down?view=picture&lens=energy");
    expect(lens("who_uses")).toBe(
      "/xray/floor/down?view=picture&lens=who_uses",
    );
    expect(lens("rooms")).toBe("/xray/floor/down?view=picture");
    expect(lens("problems")).toBe("/xray?view=picture&lens=problems");
  });
});

/** A component of its own, on a page with this address. */
const mountAt = async <T>(
  component: T,
  path: string,
  props: Record<string, unknown>,
) => {
  const router = createRouter({ history: createMemoryHistory(), routes });
  await router.push(path);
  await router.isReady();
  return mount(component as never, {
    props: props as never,
    global: {
      plugins: [router, ui],
      provide: { [HASS as symbol]: shallowRef(homeAssistant().hass) },
    },
  });
};

/** The steps of a breadcrumb under the whole home: their names and links. */
const stepsOf = (wrapper: ReturnType<typeof mount>) =>
  wrapper
    .findAll("[data-xray-crumb] li")
    .slice(1)
    .map((step) => {
      const link = step.find("a");
      return [step.text(), link.exists() ? link.attributes("href") : null];
    });

describe("the floor in where you are inside a room", () => {
  const floor = { id: "down", name: "Ground floor" };

  it.each(ALL)(
    "leads to the floor through %s only when it has a floor page",
    async (lens) => {
      const wrapper = await mountAt(
        XrayRoomWhere,
        `/xray/area/hallway?view=picture&lens=${lens}&energy=today`,
        { area: { name: "Hallway" }, floor, lens },
      );

      expect(stepsOf(wrapper)).toEqual([
        [
          "Ground floor",
          WITH_FLOOR_PAGE.includes(lens)
            ? `/xray/floor/down?view=picture${lensPart(lens)}&energy=today`
            : null,
        ],
        ["Hallway", null],
      ]);
    },
  );

  it("names no floor for a room on none", async () => {
    const wrapper = await mountAt(XrayRoomWhere, "/xray/area/hallway", {
      area: { name: "Hallway" },
      floor: undefined,
      lens: "connections",
    });

    expect(stepsOf(wrapper)).toEqual([["Hallway", null]]);
  });
});

describe("the floor in where you are on a device", () => {
  const focus = {
    floor: { id: "down", name: "Ground floor", level: 0, icon: null },
    area: { id: "hallway", name: "Hallway" },
  } as unknown as XrayFocus;

  it.each(ALL)(
    "leads to the floor through %s only when it has a floor page",
    async (lens) => {
      const wrapper = await mountAt(
        XrayFocusBar,
        `/xray/device/lamp?lens=${lens}`,
        { focus, title: "Lamp", lens },
      );

      expect(stepsOf(wrapper)[0]).toEqual([
        "Ground floor",
        WITH_FLOOR_PAGE.includes(lens)
          ? lens === "rooms"
            ? "/xray/floor/down"
            : `/xray/floor/down?lens=${lens}`
          : null,
      ]);
    },
  );

  it("follows the lens the page shows, not the one the address asks", async () => {
    // A device asked through Connections shows Rooms: no device page there.
    // Its floor leads to the floor through Rooms, not through Connections.
    const wrapper = await mountAt(
      XrayFocusBar,
      "/xray/device/lamp?lens=connections",
      { focus, title: "Lamp", lens: "rooms" },
    );

    expect(stepsOf(wrapper)[0]).toEqual(["Ground floor", "/xray/floor/down"]);
  });

  it("names the floor only, on a page without lenses", async () => {
    const wrapper = await mountAt(
      XrayFocusBar,
      "/xray/entity/light.lamp?lens=connections",
      { focus, title: "Lamp" },
    );

    expect(stepsOf(wrapper)[0]).toEqual(["Ground floor", null]);
  });
});
