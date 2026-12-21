/**
 * One floor through the Problems lens: its rooms with what wants a look in
 * them, and the repairs on the floor itself. It only shows: a repair leads
 * where the whole home's leads, to the repairs page.
 */
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import type {
  XrayProblemRepair,
  XrayProblems,
} from "@spook/shared/websocket/xray-problems";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import {
  homeAssistant,
  mountPanel,
  problemsAnswer,
  xrayOverview,
} from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
});
enableAutoUnmount(afterEach);

const device = (
  id: string,
  overrides: Partial<XrayDevice> = {},
): XrayDevice => ({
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
  twin_of: null,
  icon: null,
  ...overrides,
});

/**
 * Downstairs a kitchen with a lamp and a fridge that is not reachable, and
 * a hallway with a sensor. Upstairs a bedroom with a heater. The attic has
 * no areas.
 */
const AREAS = [
  ["kitchen", "Kitchen", "down", ["lamp", "fridge"]],
  ["hallway", "Hallway", "down", ["sensor"]],
  ["bedroom", "Bedroom", "up", ["heater"]],
] as const;

const overview = (): XrayOverview =>
  xrayOverview({
    floors: [
      { id: "attic", name: "Attic", level: 2 },
      { id: "up", name: "Upstairs", level: 1 },
      { id: "down", name: "Ground floor", level: 0 },
    ].map((floor, position) => ({
      ...floor,
      position,
      icon: null,
      outside: false,
      areas: AREAS.filter(([, , on]) => on === floor.id).map(([id]) => id),
    })),
    areas: AREAS.map(([id, name, floor, devices]) => ({
      id,
      name,
      floor,
      icon: null,
      outside: false,
      outside_from: null,
      devices: [...devices],
    })),
    devices: [
      device("lamp"),
      device("fridge", { state: "unavailable" }),
      device("sensor"),
      device("heater"),
    ],
    counts: {
      floors: 3,
      areas: AREAS.length,
      devices: 4,
      things: 4,
      entities: 4,
      hubs: 0,
      no_room: 0,
      services: 0,
      unavailable: 1,
      disabled: 0,
    },
  });

/** A repair on the floor itself, in none of its rooms. */
const ON_FLOOR: XrayProblemRepair = {
  domain: "spook",
  issue_id: "floor_unknown_references_down",
  spook: true,
  issue_domain: null,
  severity: "warning",
  translation_key: null,
  placeholders: {},
  created: "2026-12-07T07:00:00Z",
  placed_by: "owner",
  owner: { kind: "floor", id: "down" },
  names: [],
  gone: ["light.gone"],
  gone_kinds: {},
  devices: [],
  areas: [],
  floors: ["down"],
  link: "/config/repairs",
};
const ON_FLOOR_KEY = "spook.floor_unknown_references_down";

/** What the backend answers for the ground floor: the fridge, and the repair. */
const GROUND = (): XrayProblems =>
  problemsAnswer({
    counts: { devices: 1, unreachable: 1, low: 0, repairs: 1, not_in_house: 0 },
    places: [
      {
        area: "kitchen",
        floor: "down",
        devices: ["fridge"],
        fine: 1,
        total: 2,
        repairs: [],
      },
      {
        area: "hallway",
        floor: "down",
        devices: [],
        fine: 1,
        total: 1,
        repairs: [],
      },
    ],
    devices: {
      fridge: {
        name: "Fridge",
        area: "kitchen",
        mark: "unreachable",
        unreachable: { at: "2026-12-07T07:20:00Z", exact: true },
        low: null,
        on_battery: false,
        repairs: [],
      },
    },
    repairs: { [ON_FLOOR_KEY]: ON_FLOOR },
  });

const house = (problems: XrayProblems = GROUND()) => {
  const fake = homeAssistant();
  fake.state.xray = overview();
  fake.state.xrayProblems = problems;
  return fake;
};

const DOWN = "/xray/floor/down?view=picture&lens=problems";

const asked = (callWS: ReturnType<typeof homeAssistant>["callWS"]) =>
  callWS.mock.calls
    .map(([message]) => message)
    .filter((message) => message.type === "spook/xray/problems");

describe("the Problems page of one floor", () => {
  it("asks for this floor only, and draws its rooms", async () => {
    const { hass, callWS } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    expect(asked(callWS)).toEqual([
      expect.objectContaining({ floor_id: "down" }),
    ]);
    expect(asked(callWS)[0]).not.toHaveProperty("area_id");
    const rooms = wrapper
      .findAll("[data-xray-look-room]")
      .map((tile) => tile.attributes("data-xray-look-room"));
    expect(rooms).toEqual(["kitchen", "hallway"]);
    const lit = wrapper.find("[data-xray-lens][aria-current=page]");
    expect(lit.attributes("data-xray-lens")).toBe("problems");
  });

  it("leads back to the whole home, keeping the view and the lens", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    const crumb = wrapper.find("[data-xray-crumb]");
    expect(crumb.text()).toContain("Ground floor");
    expect(crumb.find("a").attributes("href")).toBe(
      "/xray?view=picture&lens=problems",
    );
    expect(wrapper.find("[data-xray-whole-home]").exists()).toBe(false);
  });

  it("puts a repair on the floor itself beside its name, and leads it where the whole home does", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    expect(wrapper.find("[data-xray-rail-note]").text()).toContain(
      'xray.look.floor_repairs {"count":1}',
    );
    const row = wrapper.find(
      "[data-xray-look-section=repairs] [data-xray-look-repair]",
    );
    expect(row.text()).toContain(
      'xray.look.side.on_floor {"floor":"Ground floor"}',
    );
    // Only to Home Assistant: nothing to fix, ignore or delete here.
    expect(row.attributes("href")).toBe("/config/repairs?historyBack=1");
    expect(wrapper.find("[data-xray-look-section=not_in_house]").exists()).toBe(
      false,
    );
  });

  it("says nothing of the floors adding up when every repair here is on this floor alone", async () => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(hass, DOWN);
    await flushPromises();

    expect(wrapper.find("[data-xray-look-apart]").exists()).toBe(false);

    await router.push("/xray/floor/down?view=list&lens=problems");
    await flushPromises();
    expect(wrapper.find("[data-xray-look-apart]").exists()).toBe(false);
  });

  it.each([
    ["a room upstairs it names", { areas: ["bedroom"], floors: ["down"] }],
    ["a floor it names", { floors: ["down", "up"] }],
    ["rooms on two floors", { areas: ["kitchen", "bedroom"], floors: [] }],
  ])(
    "says the floors do not add up when a repair here is on another floor too, by %s",
    async (_by, where) => {
      const ground = GROUND();
      ground.repairs[ON_FLOOR_KEY] = { ...ON_FLOOR, ...where };
      const { hass } = house(ground);
      const { wrapper } = await mountPanel(hass, DOWN);
      await flushPromises();

      expect(wrapper.find("[data-xray-look-apart]").text()).toContain(
        "xray.look.floor.apart",
      );
    },
  );

  it("says the floors do not add up to the home, beside the picture and in the list", async () => {
    const ground = GROUND();
    ground.repairs[ON_FLOOR_KEY] = { ...ON_FLOOR, floors: ["down", "up"] };
    const { hass } = house(ground);
    const { wrapper, router } = await mountPanel(hass, DOWN);
    await flushPromises();

    expect(wrapper.find("[data-xray-look-apart]").text()).toContain(
      "xray.look.floor.apart",
    );

    await router.push("/xray/floor/down?view=list&lens=problems");
    await flushPromises();
    expect(wrapper.find("[data-xray-look-apart]").text()).toContain(
      "xray.look.floor.apart",
    );
    expect(wrapper.find("[data-xray-crumb]").text()).toContain("Ground floor");
  });

  it("says nothing wants a look on a floor where all is fine, and no more", async () => {
    const { hass } = house(
      problemsAnswer({
        places: GROUND().places.map((place) => ({
          ...place,
          devices: [],
          fine: place.total,
        })),
      }),
    );
    const { wrapper } = await mountPanel(hass, DOWN);
    await flushPromises();

    expect(wrapper.find("[data-xray-look-nothing]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-look-apart]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-look-filter-chip]").exists()).toBe(false);
  });

  it("opens on what is not reachable, coming from the floor in Rooms", async () => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray/floor/down?view=picture",
    );
    await flushPromises();

    await wrapper.find("[data-xray-look=unreachable] a").trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.path).toBe("/xray/floor/down");
    expect(router.currentRoute.value.query).toEqual({
      lens: "problems",
      filter: "unreachable",
    });
    const chip = wrapper.find('[data-xray-look-filter-chip="unreachable"]');
    expect(chip.attributes("aria-pressed")).toBe("true");
    expect(chip.text()).toContain('{"count":1}');
  });

  it("fades a room the filter left nothing on, and says it has other problems", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(hass, `${DOWN}&filter=repairs`);
    await flushPromises();

    const kitchen = wrapper.find("[data-xray-look-room=kitchen]");
    expect(kitchen.attributes("data-fine")).toBeDefined();
    expect(kitchen.text()).not.toContain("xray.look.tile.all_fine");
    expect(kitchen.find("[data-xray-look-other]").text()).toContain(
      'xray.look.tile.other {"count":1}',
    );
    const legend = wrapper.find("[data-xray-look-legend]");
    expect(legend.text()).toContain("xray.look.legend.not_this_kind");
  });

  it("shows All for a filter this floor has nothing of, and says so in the address", async () => {
    const { hass } = house();
    const { wrapper, router } = await mountPanel(hass, `${DOWN}&filter=low`);
    await flushPromises();

    const chip = (filter: string) =>
      wrapper.find(`[data-xray-look-filter-chip=${filter}]`);
    expect(chip("all").attributes("aria-pressed")).toBe("true");
    expect(chip("low").attributes("disabled")).toBeDefined();
    expect(chip("low").attributes("aria-pressed")).toBe("false");
    expect(router.currentRoute.value.query).toEqual({
      view: "picture",
      lens: "problems",
    });
  });

  it("opens on the repair it came from", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      `/xray/floor/down?lens=problems&view=picture&filter=repairs&repair=${ON_FLOOR_KEY}`,
    );
    await flushPromises();

    expect(
      wrapper.find("[data-xray-look-repair][data-came-from]").exists(),
    ).toBe(true);
  });

  it("is led to from the name of the floor on the whole home", async () => {
    const { hass } = house();
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );
    await flushPromises();

    const link = wrapper.find("[data-xray-floor-link=down]");
    expect(link.attributes("href")).toBe(
      "/xray/floor/down?view=picture&lens=problems",
    );
    expect(link.attributes("aria-label")).toContain("xray.look.floor.open");
  });

  it("says the floor is not there, for one the home does not have", async () => {
    const fake = house();
    fake.state.refuseXrayProblems = { code: "not_found", message: "no floor" };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/gone?lens=problems",
    );
    await flushPromises();

    const missing = wrapper.find("[data-xray-missing]");
    expect(missing.text()).toContain("xray.floor.missing.title");
    expect(missing.find("a").attributes("href")).toBe("/xray?lens=problems");
  });

  it("says the floor is not there, when Problems says it is gone first", async () => {
    // Still in the overview, already gone for Problems: gone it is.
    const fake = house();
    fake.state.refuseXrayProblems = { code: "not_found", message: "no floor" };
    const { wrapper } = await mountPanel(fake.hass, DOWN);
    await flushPromises();

    expect(wrapper.find("[data-xray-missing]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-look]").exists()).toBe(false);
  });

  it("draws the floor once it is made again, while its page is open", async () => {
    // Gone when the page opened; made again with the same ID, with no
    // areas yet: a tick of the floors, naming no room.
    const fake = house();
    fake.state.refuseXrayProblems = { code: "not_found", message: "no floor" };
    const { wrapper } = await mountPanel(fake.hass, DOWN);
    await flushPromises();
    expect(wrapper.find("[data-xray-missing]").exists()).toBe(true);

    fake.state.refuseXrayProblems = undefined;
    fake.tickXray({ changed: ["floors"], areas: [] });
    await flushPromises();

    expect(wrapper.find("[data-xray-missing]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-look]").exists()).toBe(true);
  });

  it("says a floor without areas has no rooms yet", async () => {
    const { hass } = house(problemsAnswer());
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/attic?lens=problems",
    );
    await flushPromises();

    const empty = wrapper.find("[data-xray-floor-empty]");
    expect(empty.text()).toContain("xray.floor.empty.title");
    expect(wrapper.find("[data-xray-missing]").exists()).toBe(false);
  });

  it("keeps the focus when the floor's last area leaves while the list has it", async () => {
    const fake = house();
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/floor/down?view=list&lens=problems",
    );
    await flushPromises();
    const focused = wrapper.find("[data-xray-look-list-floor] a");
    (focused.element as HTMLElement).focus();
    expect(document.activeElement).toBe(focused.element);

    // Both rooms move upstairs: the floor is left without an area.
    const moved = overview();
    moved.floors = moved.floors.map((floor) => ({
      ...floor,
      areas:
        floor.id === "down"
          ? []
          : floor.id === "up"
            ? ["kitchen", "hallway", "bedroom"]
            : floor.areas,
    }));
    moved.areas = moved.areas.map((area) => ({ ...area, floor: "up" }));
    fake.state.xray = moved;
    fake.tickXray({ changed: ["areas"], areas: ["kitchen", "hallway"] });
    await flushPromises();

    const title = wrapper.find("[data-xray-floor-empty] h2");
    expect(title.exists()).toBe(true);
    expect(document.activeElement).toBe(title.element);
  });

  it("lists a repair on two floors under this floor only", async () => {
    const both = GROUND();
    both.repairs[ON_FLOOR_KEY] = { ...ON_FLOOR, floors: ["down", "up"] };
    const { hass } = house(both);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/floor/down?view=list&lens=problems",
    );
    await flushPromises();

    expect(
      wrapper
        .findAll("[data-xray-look-list-floor]")
        .map((floor) => floor.attributes("data-xray-look-list-floor")),
    ).toEqual(["down"]);
    expect(wrapper.findAll("[data-xray-look-repair]")).toHaveLength(1);
  });

  /** A home whose floor answer fails like this, while the whole home answers. */
  const floorRefused = (error: { code: string; message: string }) => {
    const fake = house();
    const faked = fake.callWS.getMockImplementation()!;
    fake.callWS.mockImplementation((async (
      message: Record<string, unknown>,
    ) => {
      if (message.type === "spook/xray/problems" && "floor_id" in message) {
        throw error;
      }
      return faked(message);
    }) as typeof faked);
    return fake;
  };
  const FROM = `repair=${ON_FLOOR_KEY}`;

  it("keeps the way back to the repair over a floor that is gone since", async () => {
    const fake = floorRefused({ code: "not_found", message: "no floor" });
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/floor/gone?lens=problems&view=picture&filter=repairs&${FROM}`,
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-missing]").exists()).toBe(true);
    expect(
      wrapper.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?${FROM}`);
  });

  it("keeps the way back to the repair over a floor whose read fails", async () => {
    const fake = floorRefused({ code: "unknown_error", message: "Nope" });
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/floor/down?lens=problems&view=picture&filter=repairs&${FROM}`,
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-problem]").exists()).toBe(true);
    expect(
      wrapper.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?${FROM}`);
  });

  it("keeps the way back to the repair over a floor without areas", async () => {
    // Spook's own repair about an empty floor: the floor's answer has it.
    const { hass } = house(
      problemsAnswer({
        counts: {
          devices: 0,
          unreachable: 0,
          low: 0,
          repairs: 1,
          not_in_house: 0,
        },
        repairs: { [ON_FLOOR_KEY]: { ...ON_FLOOR, floors: ["attic"] } },
      }),
    );
    const { wrapper } = await mountPanel(
      hass,
      `/xray/floor/attic?lens=problems&view=picture&filter=repairs&${FROM}`,
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-floor-empty]").exists()).toBe(true);
    expect(
      wrapper.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?${FROM}`);
  });

  it("says when what wants a look cannot be read", async () => {
    const fake = house();
    fake.state.refuseXrayProblems = { code: "unknown_error", message: "boom" };
    const { wrapper } = await mountPanel(fake.hass, DOWN);
    await flushPromises();

    expect(wrapper.find("[data-xray-problem]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-look]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-missing]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-loading]").exists()).toBe(false);
  });
});
