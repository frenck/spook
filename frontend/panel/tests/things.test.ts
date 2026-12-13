import type {
  HappinessThing,
  HappinessThingCheck,
} from "@spook/shared/websocket/happiness-list-things";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTLE_FOR } from "../src/composables/exclusions";
import { fakeHass } from "../../shared/tests/fake-hass";
import {
  areaOfThing,
  checkGain,
  findingName,
  groupThings,
  thingGain,
} from "../src/things";
import {
  check,
  happiness,
  homeAssistant,
  issue,
  mountPanel,
} from "./home-assistant";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

const ENTITIES = "automation_unknown_entity_references";
const ICONS = "automation_unknown_icons";

/** A rule on a thing: alone on it, with one finding, unless told otherwise. */
const hit = (
  overrides: Partial<HappinessThingCheck> = {},
): HappinessThingCheck => ({
  check: ENTITIES,
  issue_ids: [`${ENTITIES}_automation.hall_1`],
  things: 1,
  findings: [
    {
      finding: "light.hallway",
      renamed_to: null,
      renamed_at: null,
      removed_at: null,
    },
  ],
  ...overrides,
});

const thing = (
  thingId: string,
  checks: HappinessThingCheck[] = [hit()],
  kind = "entity",
): HappinessThing => ({ kind, thing_id: thingId, checks });

/** A home where the entity check would add 3 once it passes, icons 1. */
const HOME = happiness(
  {
    [ENTITIES]: check({
      lens: "configuration",
      spook_rule: true,
      state: "failed",
      credit: 0,
      gain: 3,
    }),
    [ICONS]: check({
      lens: "configuration",
      spook_rule: true,
      state: "failed",
      credit: 0,
      gain: 1,
    }),
  },
  { number: 90, total: 90, mood: "happy" },
);

const HOUSE = fakeHass({
  entities: {
    "automation.hall": { entity_id: "automation.hall", area_id: "hall" },
    "automation.kitchen": {
      entity_id: "automation.kitchen",
      device_id: "fridge",
    },
    "automation.nowhere": { entity_id: "automation.nowhere" },
    "sensor.fridge_door": {
      entity_id: "sensor.fridge_door",
      device_id: "fridge_door",
    },
  },
  devices: {
    fridge: { id: "fridge", area_id: "kitchen" },
    fridge_door: { id: "fridge_door", parent_device_id: "fridge" },
  },
  areas: {
    hall: { area_id: "hall", name: "Hall" },
    kitchen: { area_id: "kitchen", name: "Kitchen" },
  },
} as never);

describe("areaOfThing", () => {
  it("takes the entity's area, else its device's", () => {
    expect(areaOfThing(thing("automation.hall"), HOUSE)).toBe("hall");
    expect(areaOfThing(thing("automation.kitchen"), HOUSE)).toBe("kitchen");
    // Part of the fridge, without an area of its own: where the fridge is.
    expect(areaOfThing(thing("sensor.fridge_door"), HOUSE)).toBe("kitchen");
    expect(areaOfThing(thing("automation.nowhere"), HOUSE)).toBeUndefined();
    expect(areaOfThing(thing("automation.unknown"), HOUSE)).toBeUndefined();
  });

  it("is the area itself for an area, and none for a dashboard", () => {
    expect(areaOfThing(thing("hall", [], "area"), HOUSE)).toBe("hall");
    expect(
      areaOfThing(thing("dashboard-energy", [], "dashboard"), HOUSE),
    ).toBeUndefined();
  });
});

describe("what a thing costs", () => {
  it("is the gain of a check it alone fails, nothing for a shared one", () => {
    expect(checkGain(hit(), HOME)).toBe(3);
    expect(checkGain(hit({ things: 2 }), HOME)).toBe(0);
    expect(checkGain(hit(), null)).toBe(0);
  });

  it("adds up the checks it alone fails", () => {
    const both = thing("automation.hall", [hit(), hit({ check: ICONS })]);
    expect(thingGain(both, HOME)).toBe(4);
  });
});

describe("groupThings", () => {
  it("groups by area by name, the ones in none last, the costliest first", () => {
    const groups = groupThings(
      [
        thing("automation.nowhere"),
        thing("automation.kitchen"),
        thing("automation.hall", [hit({ check: ICONS })]),
        thing("automation.hall_too", [hit()]),
      ],
      fakeHass({
        ...HOUSE,
        entities: {
          ...HOUSE.entities,
          "automation.hall_too": {
            entity_id: "automation.hall_too",
            area_id: "hall",
          },
        },
      } as never),
      HOME,
    );

    expect(
      groups.map(({ areaId, things }) => [
        areaId,
        things.map((item) => item.thing_id),
      ]),
    ).toEqual([
      ["hall", ["automation.hall_too", "automation.hall"]],
      ["kitchen", ["automation.kitchen"]],
      [null, ["automation.nowhere"]],
    ]);
  });
});

describe("findingName", () => {
  const GONE = "A device that no longer exists";
  const home = fakeHass({
    states: {
      "sensor.living_room_temperature": {
        entity_id: "sensor.living_room_temperature",
        state: "21",
        attributes: { friendly_name: "Living room temperature" },
      },
      "script.goodnight": {
        entity_id: "script.goodnight",
        state: "off",
        attributes: { friendly_name: "Goodnight" },
      },
    },
    devices: {
      "0d4b5c1e9a7f4e2b8c3d6a1f5e9b7c2b": {
        id: "0d4b5c1e9a7f4e2b8c3d6a1f5e9b7c2b",
        name: "Hallway sensor",
      },
    },
    areas: { garage: { area_id: "garage", name: "Garage" } },
  } as never);

  it("puts the friendly name first, the entity ID under it", () => {
    expect(
      findingName(
        "unknown_area_sensors",
        "temperature_entity_id:sensor.living_room_temperature",
        home,
        GONE,
      ),
    ).toEqual({
      name: "Living room temperature",
      raw: false,
      detail: "sensor.living_room_temperature",
    });
    expect(findingName(ENTITIES, "light.gone", home, GONE)).toEqual({
      name: "light.gone",
      raw: true,
    });
  });

  it("says a device is gone, and keeps its ID", () => {
    const check = "script_unknown_device_references";
    expect(
      findingName(check, "0d4b5c1e9a7f4e2b8c3d6a1f5e9b7c2a", home, GONE),
    ).toEqual({
      name: GONE,
      raw: false,
      detail: "0d4b5c1e9a7f4e2b8c3d6a1f5e9b7c2a",
    });
    expect(
      findingName(check, "0d4b5c1e9a7f4e2b8c3d6a1f5e9b7c2b", home, GONE).name,
    ).toBe("Hallway sensor");
    // Split, not gone: the old ID still reaches the new devices.
    expect(
      findingName(
        "automation_split_device_references",
        "0d4b5c1e9a7f4e2b8c3d6a1f5e9b7c2a",
        home,
        GONE,
      ),
    ).toEqual({ name: "0d4b5c1e9a7f4e2b8c3d6a1f5e9b7c2a", raw: true });
  });

  it("names an area, and leaves actions and icons as they are", () => {
    expect(
      findingName("script_unknown_area_references", "garage", home, GONE).name,
    ).toBe("Garage");
    expect(
      findingName(
        "automation_unknown_service_references",
        "script.goodnight",
        home,
        GONE,
      ),
    ).toEqual({ name: "script.goodnight", raw: true });
    expect(
      findingName(
        "automation_wrong_domain_targets",
        "sensor.living_room_temperature",
        home,
        GONE,
      ).name,
    ).toBe("Living room temperature");
    expect(findingName(ICONS, "mdi:ghost", home, GONE)).toEqual({
      name: "mdi:ghost",
      raw: true,
    });
    // Spelled like an entity that exists, and still not that entity.
    expect(
      findingName(
        "lovelace_unknown_theme_references",
        "sensor.living_room_temperature",
        home,
        GONE,
      ),
    ).toEqual({ name: "sensor.living_room_temperature", raw: true });
    expect(
      findingName(ICONS, "mdi:sensor.living_room_temperature", home, GONE),
    ).toEqual({ name: "mdi:sensor.living_room_temperature", raw: true });
  });
});

const BY_ROOM = "/repairs/findings?view=room";

describe("the findings by room", () => {
  it("shows each thing with its checks, cost and why", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = HOME;
    state.things = [
      thing("automation.hall", [
        hit({
          findings: [
            {
              finding: "light.hallway",
              renamed_to: "light.hall",
              renamed_at: "2026-11-30T12:00:00+00:00",
              removed_at: null,
            },
            {
              finding: "sensor.gone",
              renamed_to: null,
              renamed_at: null,
              removed_at: "2026-11-29T12:00:00+00:00",
            },
          ],
        }),
        hit({ check: ICONS, things: 2, findings: [] }),
      ]),
    ];

    const { wrapper } = await mountPanel(hass, BY_ROOM);

    const shown = wrapper.find("[data-thing]");
    expect(shown.find("[data-thing-gain]").text()).toContain('"gain":3');
    const [entities, icons] = shown.findAll("[data-thing-check]");
    expect(entities!.find("[data-check-gain]").exists()).toBe(true);
    expect(icons!.find("[data-check-shared]").text()).toContain('"count":1');

    const whys = entities!.findAll("[data-why]").map((why) => why.text());
    expect(whys[0]).toContain("happiness.things.renamed");
    expect(whys[0]).toContain('"renamed_to":"light.hall"');
    expect(whys[1]).toContain("happiness.things.removed");
  });

  it("shows no findings for an issue about the thing itself", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = HOME;
    // Like an empty area: the thing is the finding, so the backend sends
    // none. A dashboard pointing at a missing theme of its own name still
    // has its finding.
    state.things = [
      thing("hall", [hit({ findings: [] })], "area"),
      thing(
        "kitchen",
        [
          hit({
            findings: [
              {
                finding: "kitchen",
                renamed_to: null,
                renamed_at: null,
                removed_at: null,
              },
            ],
          }),
        ],
        "dashboard",
      ),
    ];

    const { wrapper } = await mountPanel(hass, BY_ROOM);

    const findings = wrapper.findAll("[data-finding]");
    expect(findings.map((finding) => finding.text())).toEqual(["kitchen"]);
  });

  it("asks again when an issue goes, also with the happiness unmoved", async () => {
    vi.useFakeTimers();
    const { hass, state, fireIssueRegistryUpdated } = homeAssistant();
    state.happiness = HOME;
    state.things = [
      thing("automation.hall", [hit({ things: 2 })]),
      thing("automation.kitchen", [hit({ things: 2 })]),
    ];

    const { wrapper } = await mountPanel(hass, BY_ROOM);
    expect(wrapper.findAll("[data-thing]")).toHaveLength(2);

    // The kitchen is put right: the check still fails on the hall.
    state.things = [thing("automation.hall", [hit()])];
    fireIssueRegistryUpdated();
    await vi.advanceTimersByTimeAsync(SETTLE_FOR);
    await flushPromises();

    expect(wrapper.findAll("[data-thing]")).toHaveLength(1);
    expect(wrapper.find("[data-check-shared]").exists()).toBe(false);
  });

  it("keeps the export off the findings by room", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = HOME;
    state.things = [thing("automation.hall")];

    const { wrapper } = await mountPanel(hass, BY_ROOM);

    expect(wrapper.find("[data-thing]").exists()).toBe(true);
    expect(wrapper.find("[data-inventory]").exists()).toBe(false);
  });

  it("shows the things in place of the findings", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = HOME;
    state.things = [thing("automation.hall")];

    const { wrapper } = await mountPanel(hass, BY_ROOM);

    expect(wrapper.find("[data-findings-by-room]").exists()).toBe(true);
    expect(wrapper.find("[data-findings]").exists()).toBe(false);
  });

  it("shows only one rule's things, with that rule only", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = HOME;
    state.things = [
      thing("automation.hall", [hit(), hit({ check: ICONS })]),
      thing("automation.kitchen"),
    ];

    const { wrapper } = await mountPanel(hass, `${BY_ROOM}&rule=${ICONS}`);

    const shown = wrapper.findAll("[data-thing]");
    expect(shown).toHaveLength(1);
    expect(shown[0]!.findAll("[data-thing-check]")).toHaveLength(1);
    expect(wrapper.find("[data-only-rule]").exists()).toBe(true);
  });

  it("shows the ghost asleep when nothing is open, like the other views", async () => {
    const { hass, state } = homeAssistant();
    state.happiness = HOME;

    const { wrapper } = await mountPanel(hass, BY_ROOM);

    expect(wrapper.find("[data-empty-title]").text()).toContain(
      "repairs.empty.title",
    );
    expect(wrapper.find("[data-things-empty]").exists()).toBe(false);
  });

  it.each([
    ["costs nothing", "unused_blueprints_one"],
    [
      "is about no one thing",
      "energy_unknown_references_energy_unknown_references",
    ],
  ])("takes no nap when what is open %s", async (_, issueId) => {
    const { hass, state } = homeAssistant([issue({ issue_id: issueId })]);
    state.happiness = HOME;

    const { wrapper } = await mountPanel(hass, BY_ROOM);

    expect(wrapper.find("[data-things-empty]").text()).toContain(
      "happiness.things.empty",
    );
    expect(wrapper.text()).not.toContain("repairs.empty.title");
  });

  it("folds the ignored findings away below, like the other views", async () => {
    const { hass, state } = homeAssistant([
      issue({ ignored: true, dismissed_version: "2026.12.0" }),
    ]);
    state.happiness = HOME;

    const { wrapper } = await mountPanel(hass, BY_ROOM);

    expect(wrapper.find("[data-empty-title]").text()).toContain(
      "repairs.empty.title",
    );
    await wrapper.find("[data-ignored-toggle]").trigger("click");
    expect(wrapper.findAll("[data-ignored] [data-group]")).toHaveLength(1);
  });
});
