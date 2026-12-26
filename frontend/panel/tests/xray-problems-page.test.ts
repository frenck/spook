/** The Problems lens of X-ray: the whole home, its list, and a room. */
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import type { XrayProblems } from "@spook/shared/websocket/xray-problems";
import { enableAutoUnmount, flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { areaAnswer, areaDevice } from "./xray-area-fixtures";
import {
  expectCompactLegend,
  expectKeysFromTheFrame,
  expectPanEndsOverTheFrame,
  expectReadableWholeHome,
} from "./xray-frame-checks";
import {
  homeAssistant,
  mountPanel,
  problemsAnswer,
  xrayOverview,
} from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

const ROOMS = [
  ["hallway", "Hallway", ["plug", "lock", "lamp"]],
  ["kitchen", "Kitchen", ["fridge"]],
] as const;

/**
 * One floor with a hallway and a kitchen, and a phone in no room. Rooms
 * marks the plug and the phone not reachable: the overview says so.
 */
const home = (problems: XrayProblems) => {
  const fake = homeAssistant();
  fake.state.xray = xrayOverview({
    floors: [
      {
        id: "ground",
        name: "Ground floor",
        level: 0,
        icon: null,
        outside: false,
        position: 0,
        areas: ROOMS.map(([id]) => id),
      },
    ],
    areas: ROOMS.map(([id, name, devices]) => ({
      id,
      name,
      floor: "ground",
      icon: null,
      outside: false,
      outside_from: null,
      devices: [...devices],
    })),
    devices: [
      device("plug", { name: "Hall plug", state: "unavailable" }),
      device("lock", { name: "Front door lock", battery_low: true }),
      device("lamp", { name: "Hall lamp" }),
      device("fridge", { name: "Fridge" }),
      device("phone", { name: "Phone", state: "unavailable" }),
    ],
    no_room: ["phone"],
  });
  fake.state.xrayProblems = problems;

  // A room's own page asks for the room too, the way Rooms draws it.
  const faked = fake.callWS.getMockImplementation()!;
  fake.callWS.mockImplementation((async (message: Record<string, unknown>) =>
    message.type === "spook/xray/area"
      ? areaAnswer({
          area: {
            id: "hallway",
            name: "Hallway",
            floor: "ground",
            icon: null,
          },
          devices: [
            areaDevice("plug", { name: "Hall plug", state: "unavailable" }),
            areaDevice("lock", { name: "Front door lock", battery_low: true }),
            areaDevice("lamp", { name: "Hall lamp" }),
          ],
        })
      : faked(message)) as typeof faked);
  return fake;
};

/** The plug down, the lock low, and one repair of Spook's in the hallway. */
const WANTS_A_LOOK = problemsAnswer({
  counts: { devices: 2, unreachable: 1, low: 1, repairs: 1, not_in_house: 0 },
  places: [
    {
      area: "hallway",
      floor: "ground",
      devices: ["plug", "lock"],
      fine: 1,
      total: 3,
      repairs: ["spook.automation_gone"],
    },
    {
      area: "kitchen",
      floor: "ground",
      devices: [],
      fine: 1,
      total: 1,
      repairs: [],
    },
    { area: null, floor: null, devices: [], fine: 1, total: 1, repairs: [] },
  ],
  devices: {
    plug: {
      name: "Hall plug",
      area: "hallway",
      mark: "unreachable",
      unreachable: { at: "2026-12-07T07:20:00Z", exact: true },
      low: null,
      on_battery: false,
      repairs: [],
    },
    lock: {
      name: "Front door lock",
      area: "hallway",
      mark: "low",
      unreachable: null,
      low: { entity_id: "sensor.lock_battery", level: 8, said_by: "level" },
      on_battery: true,
      repairs: [],
    },
  },
  repairs: {
    "spook.automation_gone": {
      domain: "spook",
      issue_id: "automation_gone",
      spook: true,
      issue_domain: null,
      severity: "warning",
      translation_key: null,
      placeholders: {},
      created: "2026-12-07T07:00:00Z",
      placed_by: "owner",
      owner: { kind: "automation", id: "automation.hall" },
      names: [],
      gone: [],
      gone_kinds: {},
      devices: [],
      areas: ["hallway"],
      floors: [],
      link: "/config/repairs",
    },
  },
});

/** Nothing wants a look, while Rooms still marks the plug and the phone. */
const NOTHING = problemsAnswer({
  places: [
    {
      area: "hallway",
      floor: "ground",
      devices: [],
      fine: 3,
      total: 3,
      repairs: [],
    },
    {
      area: "kitchen",
      floor: "ground",
      devices: [],
      fine: 1,
      total: 1,
      repairs: [],
    },
    { area: null, floor: null, devices: [], fine: 1, total: 1, repairs: [] },
  ],
});

/** The phone in no room yet is not reachable, the hallway lock runs low. */
const PHONE_DOWN = problemsAnswer({
  counts: { devices: 2, unreachable: 1, low: 1, repairs: 0, not_in_house: 0 },
  places: NOTHING.places.map((place) =>
    place.area === null
      ? { ...place, devices: ["phone"], fine: 0 }
      : place.area === "hallway"
        ? { ...place, devices: ["lock"], fine: 2 }
        : place,
  ),
  devices: {
    lock: WANTS_A_LOOK.devices.lock!,
    phone: {
      name: "Phone",
      area: null,
      mark: "unreachable",
      unreachable: { at: "2026-12-07T07:20:00Z", exact: true },
      low: null,
      on_battery: true,
      repairs: [],
    },
  },
});

/** A repair of a floor, on a floor with no rooms. */
const EMPTY_FLOOR = problemsAnswer({
  counts: { devices: 0, unreachable: 0, low: 0, repairs: 1, not_in_house: 0 },
  places: NOTHING.places,
  repairs: {
    "spook.empty_floors": {
      ...WANTS_A_LOOK.repairs["spook.automation_gone"]!,
      issue_id: "empty_floors",
      placed_by: "named",
      owner: null,
      areas: [],
      floors: ["attic"],
    },
  },
});

type Wrapper = Awaited<ReturnType<typeof mountPanel>>["wrapper"];

const tile = (wrapper: Wrapper, area: string) =>
  wrapper.find(`[data-xray-look-room=${area}]`);
const lines = (wrapper: Wrapper, area: string) =>
  tile(wrapper, area).findAll("[data-xray-look-line]");

const asks = (callWS: ReturnType<typeof homeAssistant>["callWS"]) =>
  callWS.mock.calls.filter(
    ([message]) => message.type === "spook/xray/problems",
  ).length;

describe("the whole home through Problems", () => {
  it("draws what wants a look on its room, and fades a room where all is fine", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );

    expect(
      lines(wrapper, "hallway").map((line) => line.attributes("data-kind")),
    ).toEqual(["unreachable", "low", "repair"]);
    expect(tile(wrapper, "hallway").attributes("data-fine")).toBeUndefined();
    expect(tile(wrapper, "kitchen").attributes("data-fine")).toBeDefined();
  });

  it("says the head count in words: devices that want a look, and the repairs apart", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );

    const label = tile(wrapper, "hallway").attributes("aria-label")!;
    expect(label).toContain('xray.look.room.summary {"count":2,"total":3}');
    expect(label).toContain('xray.look.tile.repairs {"count":1}');
  });

  it("shows one kind under the filter, without moving a room", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );
    const before = tile(wrapper, "kitchen").attributes("style");

    await wrapper.find("[data-xray-look-filter-chip=low]").trigger("click");

    expect(
      lines(wrapper, "hallway").map((line) => line.attributes("data-kind")),
    ).toEqual(["low"]);
    expect(tile(wrapper, "kitchen").attributes("style")).toBe(before);
  });

  it("marks No room yet only with what the filter shows, and says its other problems then", async () => {
    const { hass } = home(PHONE_DOWN);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );
    const corner = () => wrapper.find("[data-xray-corner]");
    expect(corner().findAll(".xray-square[data-mark]")).toHaveLength(1);

    await wrapper.find("[data-xray-look-filter-chip=low]").trigger("click");

    expect(corner().findAll(".xray-square")).toHaveLength(1);
    expect(corner().findAll(".xray-square[data-mark]")).toHaveLength(0);
    // Faded like a room with nothing of this kind, but never all fine.
    expect(corner().attributes("data-fine")).toBeDefined();
    expect(corner().text()).not.toContain("xray.look.tile.all_fine");
    expect(corner().find("[data-xray-look-corner]").text()).toContain(
      'xray.look.tile.other {"count":1}',
    );
    expect(corner().attributes("aria-label")).toContain(
      'xray.look.tile.other {"count":1}',
    );
  });

  it("fades a room whose problems the filter only left out, and says it has other problems", async () => {
    const { hass } = home(PHONE_DOWN);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );

    await wrapper
      .find("[data-xray-look-filter-chip=unreachable]")
      .trigger("click");

    const hallway = tile(wrapper, "hallway");
    expect(hallway.attributes("data-fine")).toBeDefined();
    expect(hallway.text()).not.toContain("xray.look.tile.all_fine");
    expect(hallway.find("[data-xray-look-other]").text()).toContain(
      'xray.look.tile.other {"count":1}',
    );
    // No device of this kind: the head says only how many there are.
    expect(hallway.text()).not.toContain("xray.look.tile.of");
    expect(hallway.attributes("aria-label")).not.toContain(
      "xray.look.room.summary",
    );
    expect(hallway.attributes("aria-label")).toContain(
      'xray.look.tile.other {"count":1}',
    );
    // A room with nothing at all stays all fine.
    const kitchen = tile(wrapper, "kitchen");
    expect(kitchen.attributes("data-fine")).toBeDefined();
    expect(kitchen.text()).toContain("xray.look.tile.all_fine");
    expect(kitchen.find("[data-xray-look-other]").exists()).toBe(false);
  });

  it("counts what the filter shows in the head, and says the rest in words", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );

    await wrapper.find("[data-xray-look-filter-chip=low]").trigger("click");

    const hallway = tile(wrapper, "hallway");
    expect(hallway.attributes("data-fine")).toBeUndefined();
    expect(hallway.text()).toContain('xray.look.tile.of {"count":1,"total":3}');
    const label = hallway.attributes("aria-label")!;
    expect(label).toContain('xray.look.room.summary {"count":1,"total":3}');
    expect(label).not.toContain("xray.look.tile.repairs");
    expect(label).toContain('xray.look.tile.other {"count":2}');
  });

  it("says faded is nothing of this kind in the legend while a filter is on", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );
    const legends = () =>
      wrapper.findAll("[data-xray-look-legend]").map((legend) => legend.text());
    expect(
      legends().every((text) => text.includes("xray.look.legend.fine")),
    ).toBe(true);

    await wrapper.find("[data-xray-look-filter-chip=low]").trigger("click");

    expect(
      legends().every((text) =>
        text.includes("xray.look.legend.not_this_kind"),
      ),
    ).toBe(true);
    expect(
      legends().some((text) => text.includes("xray.look.legend.fine")),
    ).toBe(false);
  });

  it("calls a room it has no answer for yet nothing, not all fine", async () => {
    const { hass } = home(
      problemsAnswer({
        ...NOTHING,
        places: NOTHING.places.filter((place) => place.area !== "kitchen"),
      }),
    );
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );

    expect(tile(wrapper, "kitchen").attributes("data-fine")).toBeUndefined();
    expect(tile(wrapper, "kitchen").text()).not.toContain(
      "xray.look.tile.all_fine",
    );
    expect(tile(wrapper, "hallway").attributes("data-fine")).toBeDefined();
  });

  it("passes the keyboard and a pan let go of over the frame on to the house", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );

    await expectKeysFromTheFrame(wrapper, "[data-xray-look-frame]");
    await expectPanEndsOverTheFrame(wrapper, "[data-xray-look-frame]");
  });

  it("keeps its legend small on a phone", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );

    expectCompactLegend(wrapper.find("[data-xray-look-legend]"));
  });

  it("puts no crumb on the whole home, only a heading a screen reader hears", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );

    expectReadableWholeHome(wrapper, "[data-xray-look-frame]");
  });

  it("asks again on a tick of the repairs, never on one of the links", async () => {
    const { hass, callWS, tickXray } = home(WANTS_A_LOOK);
    await mountPanel(hass, "/xray?view=picture&lens=problems");
    const first = asks(callWS);

    tickXray({ changed: ["links"], areas: [] });
    await flushPromises();
    expect(asks(callWS)).toBe(first);

    tickXray({ changed: ["problems"], areas: [] });
    await flushPromises();
    expect(asks(callWS)).toBe(first + 1);
  });
});

describe("a home where nothing wants a look", () => {
  it("draws No room yet calm, by what Problems says, not by Rooms' marks", async () => {
    const { hass } = home(NOTHING);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?view=picture&lens=problems",
    );

    const corner = wrapper.find("[data-xray-corner]");
    expect(corner.attributes("data-fine")).toBe("");
    expect(corner.findAll(".xray-square[data-mark]")).toHaveLength(0);
    expect(corner.text()).toContain("xray.look.tile.all_fine");
    // Giving a room is Rooms' task.
    expect(corner.text()).not.toContain("xray.corner.give");
  });

  it("leaves the filter out: four zeros say nothing the side does not", async () => {
    const { hass } = home(NOTHING);
    const picture = await mountPanel(hass, "/xray?view=picture&lens=problems");
    expect(picture.wrapper.find("[data-xray-look-filter]").exists()).toBe(
      false,
    );
    expect(picture.wrapper.find("[data-xray-look-nothing]").exists()).toBe(
      true,
    );
    picture.wrapper.unmount();

    const list = await mountPanel(
      home(NOTHING).hass,
      "/xray?view=list&lens=problems",
    );
    expect(list.wrapper.find("[data-xray-look-filter]").exists()).toBe(false);
  });
});

describe("the whole home through Problems, as a list", () => {
  it("lists the rooms that want a look under their floor, and the rest in one line", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(hass, "/xray?view=list&lens=problems");

    const floor = wrapper.find("[data-xray-look-list-floor=ground]");
    expect(floor.find("[data-xray-look-list-room=hallway]").exists()).toBe(
      true,
    );
    expect(floor.find("[data-xray-look-list-room=kitchen]").exists()).toBe(
      false,
    );
    expect(wrapper.find("[data-xray-look-list-fine]").text()).toContain(
      "Kitchen",
    );
  });

  it("keeps the repair of a floor without rooms", async () => {
    const fake = home(EMPTY_FLOOR);
    fake.state.xray = {
      ...fake.state.xray,
      floors: [
        {
          id: "attic",
          name: "Attic",
          level: 1,
          icon: null,
          outside: false,
          position: 0,
          areas: [],
        },
        ...fake.state.xray.floors,
      ],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?view=list&lens=problems",
    );

    const floor = wrapper.find("[data-xray-look-list-floor=attic]");
    expect(floor.exists()).toBe(true);
    expect(floor.find("[data-xray-look-repair]").exists()).toBe(true);
  });
});

describe("a room through Problems", () => {
  it("says every reason in the side, and leads repairs to Home Assistant's own", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );

    const side = wrapper.find("[data-xray-look-room-side]");
    expect(side.find("[data-xray-look-device=plug]").text()).toContain(
      "xray.look.since.exact",
    );
    expect(side.find("[data-xray-look-device=lock]").text()).toContain(
      "xray.look.low_level",
    );
    expect(side.find("[data-xray-look-repair]").attributes("href")).toBe(
      "/config/repairs?historyBack=1",
    );
  });

  it("says a repair sits here by its room when it names nothing in it", async () => {
    const { hass } = home(
      problemsAnswer({
        ...WANTS_A_LOOK,
        repairs: {
          "spook.automation_gone": {
            ...WANTS_A_LOOK.repairs["spook.automation_gone"]!,
            placed_by: "named",
            names: [],
            devices: [],
          },
        },
      }),
    );
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );

    const side = wrapper.find("[data-xray-look-room-side]");
    expect(side.text()).toContain("xray.look.room.owner");
    expect(side.text()).not.toContain("xray.look.room.named");
  });

  it("says the repair of an empty room, instead of only that it is empty", async () => {
    const fake = home(WANTS_A_LOOK);
    const faked = fake.callWS.getMockImplementation()!;
    fake.callWS.mockImplementation((async (message: Record<string, unknown>) =>
      message.type === "spook/xray/area"
        ? areaAnswer({
            area: {
              id: "hallway",
              name: "Hallway",
              floor: "ground",
              icon: null,
            },
          })
        : faked(message)) as typeof faked);
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/area/hallway?lens=problems",
    );

    expect(wrapper.find("[data-xray-empty]").exists()).toBe(false);
    expect(
      wrapper
        .find("[data-xray-look-room-side] [data-xray-look-repair]")
        .exists(),
    ).toBe(true);
  });

  it("fades every device of a room that only has a repair", async () => {
    const { hass } = home(
      problemsAnswer({
        ...WANTS_A_LOOK,
        places: WANTS_A_LOOK.places.map((place) =>
          place.area === "hallway" ? { ...place, devices: [], fine: 3 } : place,
        ),
        devices: {},
      }),
    );
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );

    const faded = wrapper.findAll("[data-faded]").map((node) => node.text());
    expect(faded.join(" ")).toContain("Hall lamp");
    expect(faded.join(" ")).toContain("Hall plug");
  });

  it("fades the devices that are fine, and only those", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );

    const faded = wrapper.findAll("[data-faded]").map((node) => node.text());
    expect(faded.join(" ")).toContain("Hall lamp");
    expect(faded.join(" ")).not.toContain("Hall plug");
  });
});

/** The hallway repair, with a light it names that is gone. */
const FROM_HALL = "spook.automation_gone";
const WITH_GONE = problemsAnswer({
  ...WANTS_A_LOOK,
  repairs: {
    [FROM_HALL]: {
      ...WANTS_A_LOOK.repairs[FROM_HALL]!,
      gone: [
        "0d4b5c1e9a7f4e2b8c3d6a1f5e9b7c2a",
        "attic",
        "back_yard",
        "basement",
        "light.hall_ceiling",
        "night_lights",
        "user_hex_0d4b5c1e9a7f4e2b8c3d6a1f",
      ],
      gone_kinds: {
        "0d4b5c1e9a7f4e2b8c3d6a1f5e9b7c2a": "device",
        // A slug the backend cannot tell: the panel says nothing of it.
        attic: null,
        back_yard: "area",
        basement: "floor",
        "light.hall_ceiling": "entity",
        night_lights: "label",
        // Looks like nothing in particular, and it is not guessed.
        user_hex_0d4b5c1e9a7f4e2b8c3d6a1f: null,
      },
    },
  },
});

describe("a page opened from a repair", () => {
  it("says which repair over the whole home, opens on the filter it asks, and leads back to its row", async () => {
    const { hass } = home(WITH_GONE);
    const { wrapper } = await mountPanel(
      hass,
      `/xray?lens=problems&view=picture&filter=repairs&repair=${FROM_HALL}`,
    );

    const bar = wrapper.find("[data-xray-from-repair]");
    expect(bar.text()).toContain("xray.from_repair.came_from");
    // A long name without spaces, or the bare issue ID, wraps on a phone.
    expect(bar.find("[data-xray-from-repair-title]").classes()).toContain(
      "wrap-anywhere",
    );
    expect(
      bar.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?repair=${FROM_HALL}`);
    expect(
      wrapper
        .find("[data-xray-look-filter-chip=repairs]")
        .attributes("aria-pressed"),
    ).toBe("true");
    expect(
      lines(wrapper, "hallway").map((line) => line.attributes("data-kind")),
    ).toEqual(["repair"]);
  });

  it("says which repair it came from to a screen reader too", async () => {
    const { hass } = home(WITH_GONE);
    const { wrapper } = await mountPanel(
      hass,
      `/xray?lens=problems&view=picture&repair=${FROM_HALL}`,
    );

    const label = tile(wrapper, "hallway").attributes("aria-label")!;
    expect(label.match(/xray\.from_repair\.this_one/gu)).toHaveLength(1);
  });

  it("keeps a drag or a wheel on the repair bar off the picture", async () => {
    const { hass } = home(WITH_GONE);
    const { wrapper } = await mountPanel(
      hass,
      `/xray?lens=problems&view=picture&repair=${FROM_HALL}`,
    );

    const bar = wrapper.find("[data-xray-from-repair]").element;
    const leaked: string[] = [];
    for (const kind of ["pointerdown", "wheel"]) {
      bar.parentElement!.addEventListener(kind, () => leaked.push(kind));
      bar.dispatchEvent(new Event(kind, { bubbles: true }));
    }
    expect(leaked).toEqual([]);
  });

  it("follows the filter in the address, back and forward", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?lens=problems&view=picture&filter=repairs",
    );
    const pressed = () =>
      wrapper
        .find('[data-xray-look-filter-chip][aria-pressed="true"]')
        .attributes("data-xray-look-filter-chip");
    expect(pressed()).toBe("repairs");

    await router.push("/xray?lens=problems&view=picture&filter=low");
    await flushPromises();
    expect(pressed()).toBe("low");

    await router.back();
    await flushPromises();
    expect(pressed()).toBe("repairs");
    expect(router.currentRoute.value.query.filter).toBe("repairs");
  });

  it("leads back to Spook's Findings from X-ray's own door", async () => {
    const { hass } = home(WITH_GONE);
    const { wrapper } = await mountPanel(
      hass,
      `/xray?lens=problems&view=picture&repair=${FROM_HALL}`,
      "xray",
    );

    // That door only has X-ray: the way back goes through Home Assistant.
    expect(
      wrapper.find("[data-xray-from-repair-back]").attributes("href"),
    ).toBe(`/spook/repairs/findings?repair=${encodeURIComponent(FROM_HALL)}`);
  });

  it("reads a filter it does not know as all", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?lens=problems&view=picture&filter=haunted",
    );

    expect(
      wrapper
        .find("[data-xray-look-filter-chip=all]")
        .attributes("aria-pressed"),
    ).toBe("true");
    expect(
      lines(wrapper, "hallway").map((line) => line.attributes("data-kind")),
    ).toEqual(["unreachable", "low", "repair"]);
  });

  it("shows All for a filter with nothing of its kind here, and says so in the address", async () => {
    const { hass } = home(PHONE_DOWN);
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?lens=problems&view=picture&filter=repairs",
    );
    await flushPromises();

    const chip = (filter: string) =>
      wrapper.find(`[data-xray-look-filter-chip=${filter}]`);
    expect(chip("all").attributes("aria-pressed")).toBe("true");
    // Never a chip that is pressed and cannot be pressed.
    expect(chip("repairs").attributes("disabled")).toBeDefined();
    expect(chip("repairs").attributes("aria-pressed")).toBe("false");
    expect(router.currentRoute.value.query).toEqual({
      lens: "problems",
      view: "picture",
    });
  });

  it.each(["list", "picture"])(
    "says once, in the %s, that a filter from a link has nothing of its kind here",
    async (view) => {
      const { hass } = home(PHONE_DOWN);
      const { wrapper } = await mountPanel(
        hass,
        `/xray?lens=problems&view=${view}&filter=repairs`,
      );
      await flushPromises();

      const note = () => wrapper.find("[data-xray-look-filter-fell-back]");
      expect(note().attributes("role")).toBe("status");
      expect(note().text()).toContain("xray.look.filter.fell_back");

      // A chip pressed puts it away, and it stays away.
      await wrapper.find("[data-xray-look-filter-chip=low]").trigger("click");
      await flushPromises();
      expect(note().exists()).toBe(false);
      await wrapper.find("[data-xray-look-filter-chip=all]").trigger("click");
      await flushPromises();
      expect(note().exists()).toBe(false);
    },
  );

  it("puts the line away when the address moves on to a kind that is here", async () => {
    const { hass } = home(PHONE_DOWN);
    const { wrapper, router } = await mountPanel(
      hass,
      "/xray?lens=problems&view=picture&filter=repairs",
    );
    await flushPromises();
    const note = () => wrapper.find("[data-xray-look-filter-fell-back]");
    expect(note().exists()).toBe(true);

    // Back, forward or another link: the chip follows the address, and the
    // line that says I show all must not stay behind.
    await router.push("/xray?lens=problems&view=picture&filter=low");
    await flushPromises();
    expect(
      wrapper
        .find("[data-xray-look-filter-chip=low]")
        .attributes("aria-pressed"),
    ).toBe("true");
    expect(note().exists()).toBe(false);
  });

  it("says nothing of a filter from a link that has its kind here", async () => {
    const { hass } = home(PHONE_DOWN);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?lens=problems&view=picture&filter=low",
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-look-filter-fell-back]").exists()).toBe(
      false,
    );
  });

  it("shows All once the last of its kind goes, and keeps the focus on the chips", async () => {
    const fake = home(WANTS_A_LOOK);
    const { wrapper, router } = await mountPanel(
      fake.hass,
      "/xray?lens=problems&view=picture&filter=unreachable",
    );
    await flushPromises();
    const chip = (filter: string) =>
      wrapper.find(`[data-xray-look-filter-chip=${filter}]`);
    expect(chip("unreachable").attributes("aria-pressed")).toBe("true");
    (chip("unreachable").element as HTMLElement).focus();

    // The Hall plug is back: nothing is left that is not reachable.
    const devices = { lock: WANTS_A_LOOK.devices.lock! };
    fake.state.xrayProblems = problemsAnswer({
      ...WANTS_A_LOOK,
      counts: { ...WANTS_A_LOOK.counts, devices: 1, unreachable: 0 },
      places: WANTS_A_LOOK.places.map((place) =>
        place.area === "hallway"
          ? { ...place, devices: ["lock"], fine: 2 }
          : place,
      ),
      devices,
    });
    fake.tickXray({ changed: ["problems"], areas: [] });
    await flushPromises();

    expect(chip("all").attributes("aria-pressed")).toBe("true");
    expect(chip("unreachable").attributes("disabled")).toBeDefined();
    expect(chip("unreachable").attributes("aria-pressed")).toBe("false");
    expect(router.currentRoute.value.query).toEqual({
      lens: "problems",
      view: "picture",
    });
    expect(document.activeElement).toBe(chip("all").element);
    // It went while you watched: nothing to say.
    expect(wrapper.find("[data-xray-look-filter-fell-back]").exists()).toBe(
      false,
    );
  });

  it.each(["all", "unreachable"])(
    "moves the focus to the Problems lens once the last problem of all goes, from the %s chip",
    async (focusedChip) => {
      const fake = home(WANTS_A_LOOK);
      const { wrapper } = await mountPanel(
        fake.hass,
        `/xray?lens=problems&view=picture&filter=${focusedChip}`,
      );
      await flushPromises();
      (
        wrapper.find(`[data-xray-look-filter-chip=${focusedChip}]`)
          .element as HTMLElement
      ).focus();

      // Everything is fine again: the chips go, the lens bar stays.
      fake.state.xrayProblems = NOTHING;
      fake.tickXray({ changed: ["problems"], areas: [] });
      await flushPromises();

      expect(wrapper.find("[data-xray-look-filter]").exists()).toBe(false);
      const lens = wrapper.find('[data-xray-lens="problems"]');
      expect(lens.attributes("aria-current")).toBe("page");
      expect(document.activeElement).toBe(lens.element);
    },
  );

  it("says what is gone by its kind, and only shows: no fix, no ignore", async () => {
    const { hass } = home(WITH_GONE);
    const { wrapper } = await mountPanel(
      hass,
      `/xray?lens=problems&view=picture&repair=${FROM_HALL}`,
    );

    const side = wrapper.find("[data-xray-from-repair-side]");
    const kind = (id: string) =>
      side.find(`[data-xray-from-repair-gone="${id}"]`).text();
    expect(kind("light.hall_ceiling")).toContain(
      "xray.from_repair.gone_entity",
    );
    expect(kind("0d4b5c1e9a7f4e2b8c3d6a1f5e9b7c2a")).toContain(
      "xray.from_repair.gone_device",
    );
    expect(kind("back_yard")).toContain("xray.from_repair.gone_area");
    expect(kind("basement")).toContain("xray.from_repair.gone_floor");
    expect(kind("night_lights")).toContain("xray.from_repair.gone_label");
    // What the backend cannot tell is the ID alone, no sentence.
    for (const id of ["attic", "user_hex_0d4b5c1e9a7f4e2b8c3d6a1f"]) {
      expect(kind(id)).toBe(id);
    }
    expect(side.text()).toContain("xray.from_repair.only_here");
    // One note that it only shows, not two.
    expect(wrapper.text()).not.toContain("xray.look.side.only_show_text");
    expect(wrapper.text()).not.toMatch(/resolve|repairs\.ignore/u);
  });

  it("keeps the bar above a room whose own read fails", async () => {
    const fake = home(WITH_GONE);
    fake.state.refuseXray = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/area/hallway?lens=problems&repair=${FROM_HALL}`,
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-problem]").exists()).toBe(true);
    expect(
      wrapper.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?repair=${FROM_HALL}`);
  });

  it("keeps the bar over a room that is gone since", async () => {
    const fake = home(WITH_GONE);
    // Gone since the repair led here: the room and its own Problems say so.
    const faked = fake.callWS.getMockImplementation()!;
    fake.callWS.mockImplementation((async (
      message: Record<string, unknown>,
    ) => {
      if (
        message.type === "spook/xray/area" ||
        (message.type === "spook/xray/problems" && "area_id" in message)
      ) {
        throw { code: "not_found", message: "There is no area." };
      }
      return faked(message);
    }) as typeof faked);
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/area/torn_down?lens=problems&repair=${FROM_HALL}`,
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-missing]").exists()).toBe(true);
    expect(
      wrapper.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?repair=${FROM_HALL}`);
  });

  it("offers to try again when a room is gone since and the whole home cannot be read", async () => {
    const fake = home(WITH_GONE);
    const faked = fake.callWS.getMockImplementation()!;
    let homeRefused = true;
    fake.callWS.mockImplementation((async (
      message: Record<string, unknown>,
    ) => {
      if (
        message.type === "spook/xray/area" ||
        (message.type === "spook/xray/problems" && "area_id" in message)
      ) {
        throw { code: "not_found", message: "There is no area." };
      }
      if (message.type === "spook/xray/problems" && homeRefused) {
        throw { code: "unknown_error", message: "Nope" };
      }
      return faked(message);
    }) as typeof faked);
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/area/torn_down?lens=problems&repair=${FROM_HALL}`,
    );
    await flushPromises();

    expect(wrapper.find("[data-xray-missing]").exists()).toBe(true);
    const failed = wrapper.find("[data-xray-from-repair-problem]");
    expect(failed.exists()).toBe(true);

    homeRefused = false;
    await failed.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(wrapper.find("[data-xray-from-repair-problem]").exists()).toBe(
      false,
    );
    expect(
      wrapper.find("[data-xray-from-repair-back]").attributes("href"),
    ).toContain(`/repairs/findings?repair=${FROM_HALL}`);
  });

  it("lets the bar go once the repair is closed, and keeps the page", async () => {
    const fake = home(WITH_GONE);
    const { wrapper } = await mountPanel(
      fake.hass,
      `/xray/area/hallway?lens=problems&repair=${FROM_HALL}`,
    );
    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-from-repair-side]").exists()).toBe(true);

    fake.state.xrayProblems = problemsAnswer({ ...WITH_GONE, repairs: {} });
    fake.tickXray({ changed: ["problems"], areas: [] });
    await flushPromises();

    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-from-repair-side]").exists()).toBe(false);
    expect(wrapper.find("[data-xray-look-room-side]").exists()).toBe(true);
  });

  it("puts the bar of a room in the bar the picture starts under", async () => {
    const { hass } = home(WITH_GONE);
    const { wrapper } = await mountPanel(
      hass,
      `/xray/area/hallway?lens=problems&repair=${FROM_HALL}`,
    );

    expect(
      wrapper.find("[data-xray-room-bar] [data-xray-from-repair]").exists(),
    ).toBe(true);
  });

  it("shows no bar for a repair that is not open", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?lens=problems&view=picture&repair=spook.long_gone",
    );

    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(false);
  });
});

describe("the repair a page was opened from, among the others", () => {
  /** Two repairs in the hallway: the one opened from comes second. */
  const TWO = problemsAnswer({
    ...WITH_GONE,
    places: WITH_GONE.places.map((place) =>
      place.area === "hallway"
        ? { ...place, repairs: ["spook.other", FROM_HALL] }
        : place,
    ),
    repairs: {
      "spook.other": {
        ...WITH_GONE.repairs[FROM_HALL]!,
        issue_id: "other",
        gone: [],
        gone_kinds: {},
      },
      [FROM_HALL]: WITH_GONE.repairs[FROM_HALL]!,
    },
  });

  it("comes first on its tile, ringed and pinned", async () => {
    const { hass } = home(TWO);
    const { wrapper } = await mountPanel(
      hass,
      `/xray?lens=problems&view=picture&filter=repairs&repair=${FROM_HALL}`,
    );

    const [first, second] = lines(wrapper, "hallway");
    expect(first!.attributes("data-came-from")).toBeDefined();
    expect(first!.find(".xray-came-from-pin").exists()).toBe(true);
    expect(second!.attributes("data-came-from")).toBeUndefined();
  });

  it("comes first in the side of the whole home and of the room, and says so in words", async () => {
    for (const path of [
      `/xray?lens=problems&view=picture&repair=${FROM_HALL}`,
      `/xray/area/hallway?lens=problems&repair=${FROM_HALL}`,
    ]) {
      const { hass } = home(TWO);
      const { wrapper } = await mountPanel(hass, path);

      const rows = wrapper.findAll("[data-xray-look-repair]");
      expect(rows[0]!.attributes("data-came-from")).toBeDefined();
      expect(rows[0]!.find("[data-xray-came-from-note]").text()).toContain(
        "xray.from_repair.this_one",
      );
      expect(
        rows.slice(1).every((row) => !row.attributes("data-came-from")),
      ).toBe(true);
      wrapper.unmount();
    }
  });

  it("keeps the bar, What is gone and the mark in the List", async () => {
    const { hass } = home(TWO);
    const { wrapper } = await mountPanel(
      hass,
      `/xray?lens=problems&view=list&repair=${FROM_HALL}`,
    );

    expect(wrapper.find("[data-xray-from-repair]").exists()).toBe(true);
    expect(wrapper.find("[data-xray-from-repair-side]").exists()).toBe(true);
    const marked = wrapper.findAll("[data-came-from]");
    expect(marked).toHaveLength(1);
    expect(marked[0]!.find("[data-xray-came-from-note]").text()).toContain(
      "xray.from_repair.this_one",
    );
    // First of its room.
    const hallway = wrapper.find('[data-xray-look-list-room="hallway"]');
    expect(
      hallway.find(".xray-look-row").attributes("data-came-from"),
    ).toBeDefined();
  });

  it("sizes its tile for the repair it brought up from under More", async () => {
    // Three short repairs before it, so it is fifth, and a long title.
    const short = (id: string) => ({
      ...WITH_GONE.repairs[FROM_HALL]!,
      issue_id: id,
      gone: [],
      gone_kinds: {},
    });
    const FIFTH = problemsAnswer({
      ...WITH_GONE,
      places: WITH_GONE.places.map((place) =>
        place.area === "hallway"
          ? { ...place, repairs: ["spook.a", "spook.b", FROM_HALL] }
          : place,
      ),
      repairs: {
        "spook.a": short("a"),
        "spook.b": short("b"),
        [FROM_HALL]: {
          ...WITH_GONE.repairs[FROM_HALL]!,
          issue_id: "goodnight uses a light that is gone ".repeat(6).trim(),
        },
      },
    });
    const height = async (path: string) => {
      const { hass } = home(FIFTH);
      const { wrapper } = await mountPanel(hass, path);
      const style = tile(wrapper, "hallway").attributes("style") ?? "";
      wrapper.unmount();
      return Number(/height:\s*([\d.]+)px/u.exec(style)?.[1]);
    };

    const plain = await height("/xray?lens=problems&view=picture");
    const opened = await height(
      `/xray?lens=problems&view=picture&repair=${FROM_HALL}`,
    );

    expect(plain).toBeGreaterThan(0);
    expect(opened).toBeGreaterThan(plain);
  });

  it("keeps its tile tall enough for what a filter shows after the repair moves up", async () => {
    // Three low batteries and a short repair. First, the repair pushes the
    // last one under More, but Running low still shows it: its name counts.
    const lock = WANTS_A_LOOK.devices.lock!;
    const withLast = (name: string) =>
      problemsAnswer({
        ...WANTS_A_LOOK,
        places: WANTS_A_LOOK.places.map((place) =>
          place.area === "hallway"
            ? { ...place, devices: ["a", "b", "z"] }
            : place,
        ),
        devices: {
          a: { ...lock, name: "A lock" },
          b: { ...lock, name: "B lock" },
          z: { ...lock, name },
        },
      });
    const height = async (answer: ReturnType<typeof problemsAnswer>) => {
      const { hass } = home(answer);
      const { wrapper } = await mountPanel(
        hass,
        `/xray?lens=problems&view=picture&repair=${FROM_HALL}`,
      );
      const style = tile(wrapper, "hallway").attributes("style") ?? "";
      wrapper.unmount();
      return Number(/height:\s*([\d.]+)px/u.exec(style)?.[1]);
    };

    const short = await height(withLast("Z lock"));
    const long = await height(
      withLast("Z lock with a name long enough to wrap ".repeat(4).trim()),
    );

    expect(short).toBeGreaterThan(0);
    expect(long).toBeGreaterThan(short);
  });

  it("marks it outside the house too, in the side and in the List", async () => {
    const OUTSIDE = problemsAnswer({
      ...WANTS_A_LOOK,
      places: WANTS_A_LOOK.places.map((place) => ({ ...place, repairs: [] })),
      repairs: {
        "spook.other": {
          ...WANTS_A_LOOK.repairs[FROM_HALL]!,
          issue_id: "other",
        },
        [FROM_HALL]: WANTS_A_LOOK.repairs[FROM_HALL]!,
      },
      not_in_house: [{ domain: "spook", repairs: ["spook.other", FROM_HALL] }],
    });
    for (const view of ["picture", "list"]) {
      const { hass } = home(OUTSIDE);
      const { wrapper } = await mountPanel(
        hass,
        `/xray?lens=problems&view=${view}&repair=${FROM_HALL}`,
      );

      const rows = wrapper
        .find("[data-xray-look-section=not_in_house]")
        .findAll("[data-xray-look-repair]");
      expect(rows).toHaveLength(2);
      expect(rows[0]!.attributes("data-came-from")).toBeDefined();
      expect(rows[0]!.find("[data-xray-came-from-note]").exists()).toBe(true);
      expect(rows[1]!.attributes("data-came-from")).toBeUndefined();
      wrapper.unmount();
    }
  });

  it("comes first among the repairs of its floor in the List", async () => {
    const floorRepair = (id: string) => ({
      ...EMPTY_FLOOR.repairs["spook.empty_floors"]!,
      issue_id: id,
    });
    const TWO_ON_FLOOR = problemsAnswer({
      ...EMPTY_FLOOR,
      counts: { ...EMPTY_FLOOR.counts, repairs: 2 },
      repairs: {
        "spook.first": floorRepair("first"),
        "spook.second": floorRepair("second"),
      },
    });
    const fake = home(TWO_ON_FLOOR);
    fake.state.xray = {
      ...fake.state.xray,
      floors: [
        {
          id: "attic",
          name: "Attic",
          level: 1,
          icon: null,
          outside: false,
          position: 0,
          areas: [],
        },
        ...fake.state.xray.floors,
      ],
    };
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray?lens=problems&view=list&repair=spook.second",
    );

    const rows = wrapper
      .find("[data-xray-look-list-floor-repairs]")
      .findAll("[data-xray-look-repair]");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.attributes("data-came-from")).toBeDefined();
  });

  it("marks nothing without a repair to come from", async () => {
    const { hass } = home(TWO);
    const { wrapper } = await mountPanel(
      hass,
      "/xray?lens=problems&view=picture",
    );

    expect(wrapper.find("[data-came-from]").exists()).toBe(false);
  });
});

describe("the frame of a room", () => {
  it("keeps the legend and More to the right off the picture, in a frame of their own", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );

    const frame = wrapper.find("[data-xray-room-frame]");
    expect(frame.exists()).toBe(true);
    expect(frame.element.closest(".xray-canvas")).toBeNull();
    expect(frame.find("ul").exists()).toBe(true);
  });

  it("still pans and zooms by keyboard from a button in the frame", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );

    const world = () =>
      (wrapper.find(".xray-world").element as HTMLElement).style.transform;
    const before = world();
    const button = wrapper.find("[data-xray-room-frame] button");
    expect(button.exists()).toBe(true);
    await button.trigger("keydown", { key: "ArrowLeft" });

    expect(world()).not.toBe(before);
  });

  it("lets go of a pan when the pointer comes up over the frame", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );

    await expectPanEndsOverTheFrame(wrapper, "[data-xray-room-frame]");
  });

  /** Measures everything again, as after something changed size. */
  let measureAgain = () => {};
  /** A desktop as tall as `height`, measured at once: happy-dom lays nothing out. */
  const desktop = (height: number) => {
    const measures: (() => void)[] = [];
    measureAgain = () => {
      for (const measure of measures) {
        measure();
      }
    };
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly measure: () => void) {
          measures.push(measure);
        }
        observe() {
          this.measure();
        }
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
      height,
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(700);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
    // The frame floats until it is told otherwise, as from lg.
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      position: "absolute",
    } as CSSStyleDeclaration);
  };

  it("floats the frame over a room that ends above it at rest", async () => {
    desktop(5000);
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );

    const frame = wrapper.find("[data-xray-room-frame]");
    expect(frame.attributes("data-floats")).toBe("true");
    expect(frame.classes()).toContain("lg:absolute");
  });

  it("keeps the frame floating while a person pans, whatever it grows to", async () => {
    desktop(5000);
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );
    const frame = () => wrapper.find("[data-xray-room-frame]");
    expect(frame().attributes("data-floats")).toBe("true");

    // Panned, More to the right can come up over the zoom: the frame grows
    // taller than the room leaves under it. Where it goes is the room at
    // rest's to say, not the pan's.
    await wrapper.find(".xray-canvas").trigger("keydown", { key: "ArrowLeft" });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.matches("[data-xray-room-frame]") ? 4900 : 60;
      },
    );
    measureAgain();
    await flushPromises();
    expect(frame().attributes("data-floats")).toBe("true");
  });

  it("gives the frame a row of its own under a room that runs on under it, and keeps it there while a person pans and zooms", async () => {
    desktop(200);
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );

    const frame = () => wrapper.find("[data-xray-room-frame]");
    expect(frame().attributes("data-floats")).toBeUndefined();
    expect(frame().classes()).not.toContain("lg:absolute");
    expect(frame().classes()).toContain("bg-(--xray-canvas)");

    // Panned up and zoomed out, the room would end above it now: the frame
    // stays where the room at rest put it.
    const canvas = wrapper.find(".xray-canvas");
    await canvas.trigger("keydown", { key: "ArrowUp" });
    await canvas.trigger("keydown", { key: "-" });
    await canvas.trigger("keydown", { key: "-" });
    expect(frame().attributes("data-floats")).toBeUndefined();
  });

  it("measures the frame again on a wider desktop, also once it has a row of its own", async () => {
    desktop(5000);
    // The frame floats only while it is drawn floating, like a browser says.
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element: Element) =>
        ({
          position: element.classList.contains("lg:absolute")
            ? "absolute"
            : "static",
        }) as CSSStyleDeclaration,
    );
    // Narrow, the legend wraps: the floating frame is too tall for the room.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.matches("[data-xray-room-frame]") ? 4900 : 60;
      },
    );
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );
    const frame = () => wrapper.find("[data-xray-room-frame]");
    expect(frame().attributes("data-floats")).toBeUndefined();

    // Wider, the legend fits on one line and the frame would clear the room.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
    measureAgain();
    await flushPromises();
    measureAgain();
    await flushPromises();
    expect(frame().attributes("data-floats")).toBe("true");
  });

  it("measures the frame again once back at rest, when the desktop got wider while panned", async () => {
    desktop(5000);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element: Element) =>
        ({
          position: element.classList.contains("lg:absolute")
            ? "absolute"
            : "static",
        }) as CSSStyleDeclaration,
    );
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.matches("[data-xray-room-frame]") ? 4900 : 60;
      },
    );
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );
    const frame = () => wrapper.find("[data-xray-room-frame]");
    expect(frame().attributes("data-floats")).toBeUndefined();

    // Panned, then wider: the frame stays put while the person pans.
    const canvas = wrapper.find(".xray-canvas");
    await canvas.trigger("keydown", { key: "ArrowLeft" });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
    measureAgain();
    await flushPromises();
    expect(frame().attributes("data-floats")).toBeUndefined();

    // Back at rest, it is measured at the new width, and fits. Without a
    // word from the frame's observer: a browser sends none for a frame
    // that keeps its size.
    await canvas.trigger("keydown", { key: "0" });
    await flushPromises();
    expect(frame().attributes("data-floats")).toBe("true");
  });

  it("measures a floating frame again once back at rest, also when it keeps its size", async () => {
    desktop(5000);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element: Element) =>
        ({
          position: element.classList.contains("lg:absolute")
            ? "absolute"
            : "static",
        }) as CSSStyleDeclaration,
    );
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );
    const frame = () => wrapper.find("[data-xray-room-frame]");
    expect(frame().attributes("data-floats")).toBe("true");

    // Panned, then narrower: the legend wraps and the floating frame grows
    // too tall for the room. It stays put while the person pans.
    const canvas = wrapper.find(".xray-canvas");
    await canvas.trigger("keydown", { key: "ArrowUp" });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(500);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.matches("[data-xray-room-frame]") ? 4900 : 60;
      },
    );
    measureAgain();
    await flushPromises();
    expect(frame().attributes("data-floats")).toBe("true");

    // Back at rest, Fit measures it, with no word from its observer, and
    // the frame takes a row of its own.
    await canvas.trigger("keydown", { key: "0" });
    await flushPromises();
    expect(frame().attributes("data-floats")).toBeUndefined();
  });

  it("measures a frame with a row of its own again when the room changes live", async () => {
    desktop(5000);
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      (element: Element) =>
        ({
          position: element.classList.contains("lg:absolute")
            ? "absolute"
            : "static",
        }) as CSSStyleDeclaration,
    );
    // With what it holds now, the floating frame is too tall for the room.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.matches("[data-xray-room-frame]") ? 4900 : 60;
      },
    );
    const fake = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      fake.hass,
      "/xray/area/hallway?lens=problems",
    );
    const frame = () => wrapper.find("[data-xray-room-frame]");
    expect(frame().attributes("data-floats")).toBeUndefined();

    // The lamp leaves the hallway, and with it what made the frame tall.
    // No word from the frame's observer: in its own row it says nothing.
    const faked = fake.callWS.getMockImplementation()!;
    fake.callWS.mockImplementation((async (message: Record<string, unknown>) =>
      message.type === "spook/xray/area"
        ? areaAnswer({
            area: {
              id: "hallway",
              name: "Hallway",
              floor: "ground",
              icon: null,
            },
            devices: [
              areaDevice("plug", { name: "Hall plug", state: "unavailable" }),
              areaDevice("lock", {
                name: "Front door lock",
                battery_low: true,
              }),
            ],
          })
        : faked(message)) as typeof faked);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
    fake.tickXray({ changed: ["devices"], areas: ["hallway"] });
    await flushPromises();

    expect(wrapper.find("[data-xray-device=lamp]").exists()).toBe(false);
    expect(frame().attributes("data-floats")).toBe("true");
  });

  it("keeps the legend and the controls on one row on a desktop", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );

    // Wrapped, the controls would climb over the cards of the room: the
    // legend wraps its own items instead.
    const frame = wrapper.find("[data-xray-room-frame]");
    expect(frame.classes()).toContain("lg:flex-nowrap");
    expect(frame.find("[data-xray-frame-controls]").classes()).toContain(
      "lg:shrink-0",
    );
  });

  it("grows the picture with its frame on a short phone, instead of spilling over the side", async () => {
    const { hass } = home(WANTS_A_LOOK);
    const { wrapper } = await mountPanel(
      hass,
      "/xray/area/hallway?lens=problems",
    );

    // The canvas keeps 360 pixels and the frame sits under it: a fixed
    // height below that would let both run into the side.
    const picture = wrapper.find("[data-xray-room-frame]").element
      .parentElement!;
    expect(picture.classList).toContain("min-h-[85dvh]");
    expect(picture.classList).not.toContain("h-[85dvh]");
  });
});
