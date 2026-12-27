/**
 * The What uses it lens, read: plain functions of the home and the counts,
 * so the same home reads the same.
 */
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import type { XrayUsageCounts } from "@spook/shared/websocket/xray-usage-counts";
import { describe, expect, it } from "vitest";
import { readHome } from "../src/xray";
import { deviceIcon } from "../src/xray-area-icons";
import { countOf, LOTS, readUses, useMarkOf } from "../src/xray-uses";
import {
  ghostSentence,
  kindsSentence,
  placeName,
  roomSentence,
  someNames,
  thingSentence,
} from "../src/xray-uses-words";
import { xrayOverview } from "./home-assistant";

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
  icon: null,
  twin_of: null,
  ...overrides,
});

/** Strings as keys with their values, the way the page tests see them. */
const t = (key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key;

const NOT_READ: XrayUsageCounts["not_read"] = {
  dashboards_not_loaded: [],
  dashboards_drawn_by_home_assistant: [],
  disabled: { automation: 0, script: 0 },
  unsure: [],
  devices_read_in: ["automation", "script"],
  yaml_template_entities_read_for: ["area", "floor", "label"],
};

/**
 * A kitchen with a lamp, a fridge and a plug, and a printer in no room.
 * The lamp has a twin from a second integration.
 */
const HOME = readHome(
  xrayOverview({
    floors: [
      {
        id: "ground",
        name: "Ground",
        level: 0,
        icon: null,
        outside: false,
        position: 0,
        areas: ["kitchen"],
      },
    ],
    areas: [
      {
        id: "kitchen",
        name: "Kitchen",
        floor: "ground",
        icon: null,
        outside: false,
        outside_from: null,
        devices: ["lamp", "fridge", "plug"],
      },
    ],
    devices: [
      device("lamp", { domain: "light" }),
      device("lamp_twin", { twin_of: "lamp" }),
      device("fridge"),
      device("plug"),
      device("printer"),
    ],
    no_room: ["printer"],
  }),
);

const counts = (overrides: Partial<XrayUsageCounts> = {}): XrayUsageCounts => ({
  things: {
    lamp: { direct: 4, through: 1, kinds: { automation: 4, dashboard: 1 } },
    fridge: { direct: 0, through: 1, kinds: { dashboard: 1 } },
  },
  areas: {
    kitchen: { direct: 4, through: 2, kinds: { automation: 4, dashboard: 2 } },
  },
  floors: {},
  behind: {},
  places: 7,
  kinds: { automation: 5, dashboard: 2 },
  not_read: NOT_READ,
  ...overrides,
});

describe("readUses", () => {
  it("marks a thing by how many places use it, by name and through together", () => {
    const reading = readUses(HOME, xrayOverview(), counts());

    expect(reading.marks.get("lamp")).toBe("lots");
    // Only through the kitchen: still used.
    expect(reading.marks.get("fridge")).toBe("used");
    expect(reading.marks.get("plug")).toBe("nowhere");
    expect(reading.marks.get("printer")).toBe("nowhere");
    // The twin is the lamp: it has no square of its own.
    expect(reading.marks.has("lamp_twin")).toBe(false);
  });

  it("draws a thing as a hub when its twin is one, the way the picture does", () => {
    const overview = xrayOverview({
      areas: [
        {
          id: "kitchen",
          name: "Kitchen",
          floor: null,
          icon: null,
          outside: false,
          outside_from: null,
          devices: ["bridge"],
        },
      ],
      devices: [
        device("bridge", { domain: "light" }),
        device("bridge_twin", { twin_of: "bridge", kind: "hub" }),
      ],
    });
    const hub = readUses(readHome(overview), overview, counts());
    const plain = readUses(
      readHome(overview),
      { ...overview, devices: [device("bridge", { domain: "light" })] },
      counts(),
    );

    expect(hub.things.get("bridge")!.icon).not.toBe(
      plain.things.get("bridge")!.icon,
    );
  });

  it("keeps the device class of a thing for its icon, like the focus page", () => {
    const overview = xrayOverview({
      areas: [
        {
          id: "hall",
          name: "Hall",
          floor: null,
          icon: null,
          outside: false,
          outside_from: null,
          devices: ["motion", "door"],
        },
      ],
      devices: [
        device("motion", { domain: "binary_sensor", device_class: "motion" }),
        device("door", { domain: "binary_sensor", device_class: "door" }),
      ],
    });
    const reading = readUses(readHome(overview), overview, counts());

    expect(reading.things.get("motion")!.icon).toBe(
      deviceIcon({
        kind: "device",
        domain: "binary_sensor",
        device_class: "motion",
      }),
    );
    expect(reading.things.get("door")!.icon).toBe(
      deviceIcon({
        kind: "device",
        domain: "binary_sensor",
        device_class: "door",
      }),
    );
  });

  it("calls a thing used by a lot from LOTS places on", () => {
    expect(useMarkOf(0)).toBe("nowhere");
    expect(useMarkOf(LOTS - 1)).toBe("used");
    expect(useMarkOf(LOTS)).toBe("lots");
  });

  it("marks a hub found only through what is behind it, and only that one", () => {
    expect(useMarkOf(0, 3)).toBe("behind");
    // Its own use is the stronger fact.
    expect(useMarkOf(1, 3)).toBe("used");
    expect(useMarkOf(LOTS, 3)).toBe("lots");
    expect(useMarkOf(0, 0)).toBe("nowhere");
  });

  it("keeps a hub found through what is behind it among found nowhere", () => {
    const reading = readUses(
      HOME,
      xrayOverview(),
      counts({
        behind: {
          plug: { places: 2, kinds: { automation: 2 } },
          printer: { places: 1, kinds: { dashboard: 1 } },
          // A hub with its own use: no other mark, the count still read.
          lamp: { places: 3, kinds: { automation: 3 } },
        },
      }),
    );

    expect(reading.marks.get("plug")).toBe("behind");
    // In No room yet as well.
    expect(reading.marks.get("printer")).toBe("behind");
    expect(reading.marks.get("lamp")).toBe("lots");
    expect(reading.things.get("lamp")!.behind).toBe(3);
    expect(reading.things.get("fridge")!.behind).toBe(0);

    // The counts stay what the tool says: found nowhere, of those hubs.
    expect(reading.nowhere.map((thing) => thing.device.id)).toEqual([
      "plug",
      "printer",
    ]);
    expect(reading.behind).toBe(2);
    expect(reading.rooms.get("kitchen")).toMatchObject({
      nowhere: 1,
      behind: 1,
    });
    expect(reading.rooms.get(null)).toMatchObject({ nowhere: 1, behind: 1 });
    expect(reading.floors[0]).toMatchObject({ nowhere: 1, behind: 1 });
  });

  it("reads a count by its own key only, like countOf", () => {
    const reading = readUses(
      HOME,
      xrayOverview(),
      counts({ behind: Object.create({ plug: { places: 9, kinds: {} } }) }),
    );

    expect(reading.marks.get("plug")).toBe("nowhere");
  });

  it("counts the things found nowhere: those without a count", () => {
    const reading = readUses(HOME, xrayOverview(), counts());

    expect(reading.devices).toBe(4);
    expect(reading.used).toBe(2);
    expect(reading.nowhere.map((thing) => thing.device.id)).toEqual([
      "plug",
      "printer",
    ]);
    expect(reading.rooms.get("kitchen")!.nowhere).toBe(1);
    expect(reading.rooms.get(null)!.nowhere).toBe(1);
    expect(reading.floors[0]!.nowhere).toBe(1);
  });

  it("names the things used the most, the most first", () => {
    const reading = readUses(HOME, xrayOverview(), counts());

    expect(
      reading.most.map((thing) => [thing.device.id, thing.places]),
    ).toEqual([
      ["lamp", 5],
      ["fridge", 1],
    ]);
    expect(reading.most[0]!.area?.id).toBe("kitchen");
  });

  it("orders things used as often by name, so the list never jumps", () => {
    const reading = readUses(
      HOME,
      xrayOverview(),
      counts({
        things: {
          plug: { direct: 2, through: 0, kinds: { automation: 2 } },
          fridge: { direct: 2, through: 0, kinds: { automation: 2 } },
        },
      }),
    );

    expect(reading.most.map((thing) => thing.device.id)).toEqual([
      "fridge",
      "plug",
    ]);
  });

  it("counts only what the counts hold, never what every object has", () => {
    const held = { kitchen: { direct: 1, through: 0, kinds: {} } };

    expect(countOf(held, "kitchen")).toBe(held.kitchen);
    expect(countOf(held, "constructor")).toBeUndefined();
    expect(countOf(held, "toString")).toBeUndefined();
  });

  it("keeps a room nothing uses, with nothing in it", () => {
    const reading = readUses(HOME, xrayOverview(), counts({ areas: {} }));

    expect(reading.rooms.get("kitchen")).toEqual({
      kinds: {},
      places: 0,
      used: 2,
      nowhere: 1,
      behind: 0,
    });
  });

  it("counts what is used in No room yet, though nothing can name the corner", () => {
    const reading = readUses(
      HOME,
      xrayOverview(),
      counts({
        things: { printer: { direct: 2, through: 0, kinds: { script: 2 } } },
      }),
    );

    expect(reading.rooms.get(null)).toEqual({
      kinds: {},
      places: 0,
      used: 1,
      nowhere: 0,
      behind: 0,
    });
    expect(roomSentence(reading.rooms.get(null)!, "en", t)).toBe(
      'xray.uses.tile.used_devices {"count":1}',
    );
  });

  it("tells a place it could not load from one it is not sure of", () => {
    const reading = readUses(
      HOME,
      xrayOverview(),
      counts({
        not_read: {
          ...NOT_READ,
          disabled: { automation: 2, script: 1 },
          dashboards_not_loaded: ["Wall tablet"],
          unsure: [
            {
              kind: "automation",
              id: "a",
              name: "Vacation lights",
              unsure: ["template"],
            },
            { kind: "script", id: "b", name: "Broken", unsure: ["not_loaded"] },
          ],
        },
      }),
    );

    expect(reading.unsure.map((place) => place.name)).toEqual([
      "Vacation lights",
    ]);
    expect(reading.notLoaded.map((place) => place.name)).toEqual(["Broken"]);
    expect(reading.disabled).toBe(3);
    expect(reading.dashboardsNotLoaded).toEqual(["Wall tablet"]);
  });

  it("keeps the dashboards Home Assistant draws by itself: it could not read them", () => {
    const reading = readUses(
      HOME,
      xrayOverview(),
      counts({
        not_read: {
          ...NOT_READ,
          dashboards_drawn_by_home_assistant: ["lovelace"],
        },
      }),
    );

    expect(reading.dashboardsDrawn).toEqual(["lovelace"]);
  });
});

describe("the words", () => {
  it("says the kinds in Spook's order, a label and its number each", () => {
    expect(
      kindsSentence({ dashboard: 1, automation: 7, script: 2 }, "en", t),
    ).toBe(
      'xray.uses.kinds.automation {"count":7}, xray.uses.kinds.script {"count":2}, xray.uses.kinds.dashboard {"count":1}',
    );
    expect(kindsSentence({}, "en", t)).toBeUndefined();
  });

  it("leads a room with what uses something in it, then what is found nowhere", () => {
    expect(
      roomSentence(
        { kinds: { automation: 2 }, places: 2, used: 1, nowhere: 3, behind: 0 },
        "en",
        t,
      ),
    ).toBe(
      'xray.uses.tile.used_by {"kinds":"xray.uses.kinds.automation {\\"count\\":2}"} · xray.uses.tile.nowhere {"count":3}',
    );
    expect(
      roomSentence(
        { kinds: {}, places: 0, used: 0, nowhere: 0, behind: 0 },
        "en",
        t,
      ),
    ).toBe("xray.uses.tile.nothing");
  });

  it("says how many places name a device behind a hub, apart", () => {
    const reading = readUses(
      HOME,
      xrayOverview(),
      counts({
        behind: {
          plug: { places: 2, kinds: { automation: 2 } },
          lamp: { places: 3, kinds: { automation: 3 } },
        },
      }),
    );

    expect(thingSentence(reading.things.get("plug")!, "en", t)).toBe(
      'xray.uses.side.behind_short {"count":2}',
    );
    expect(thingSentence(reading.things.get("lamp")!, "en", t)).toBe(
      'xray.uses.side.used_by {"kinds":"xray.uses.kinds.automation {\\"count\\":4}, xray.uses.kinds.dashboard {\\"count\\":1}"} xray.uses.room.device.behind_also {"count":3}',
    );
    // Nothing extra without `behind`.
    expect(thingSentence(reading.things.get("printer")!, "en", t)).toBe(
      "xray.uses.side.nowhere_short",
    );
  });

  it("names a place with its kind", () => {
    expect(placeName({ kind: "dashboard", name: "Map" }, t)).toBe(
      'xray.uses.named.dashboard {"name":"Map"}',
    );
  });

  it("says found nowhere is not the same as unused, and every device used when so", () => {
    const some = readUses(HOME, xrayOverview(), counts());
    expect(ghostSentence(some, t)).toContain(
      'xray.uses.side.say_nowhere_many {"count":2}',
    );

    const all = readUses(
      HOME,
      xrayOverview(),
      counts({
        things: Object.fromEntries(
          ["lamp", "fridge", "plug", "printer"].map((id) => [
            id,
            { direct: 1, through: 0, kinds: { automation: 1 } },
          ]),
        ),
      }),
    );
    expect(ghostSentence(all, t)).toContain("xray.uses.side.say_every");

    const none = readUses(HOME, xrayOverview(), counts({ things: {} }));
    expect(ghostSentence(none, t)).toContain("xray.uses.side.say_nothing");
  });

  it("speaks of the room's devices in a room, never of all of yours", () => {
    const none = readUses(HOME, xrayOverview(), counts({ things: {} }));
    const inRoom = ghostSentence(none, t, "room");
    expect(inRoom).toContain("xray.uses.room.say_nothing");
    expect(inRoom).not.toContain("xray.uses.side.say_nothing");

    const all = readUses(
      HOME,
      xrayOverview(),
      counts({
        things: Object.fromEntries(
          ["lamp", "fridge", "plug", "printer"].map((id) => [
            id,
            { direct: 1, through: 0, kinds: { automation: 1 } },
          ]),
        ),
      }),
    );
    expect(ghostSentence(all, t, "room")).toContain("xray.uses.room.say_every");
  });

  it("speaks of the floor's devices on a floor, never of all of yours", () => {
    const none = readUses(HOME, xrayOverview(), counts({ things: {} }));
    const onFloor = ghostSentence(none, t, "floor");
    expect(onFloor).toContain("xray.uses.floor.say_nothing");
    expect(onFloor).not.toContain("xray.uses.side.say_nothing");

    const all = readUses(
      HOME,
      xrayOverview(),
      counts({
        things: Object.fromEntries(
          ["lamp", "fridge", "plug", "printer"].map((id) => [
            id,
            { direct: 1, through: 0, kinds: { automation: 1 } },
          ]),
        ),
      }),
    );
    expect(ghostSentence(all, t, "floor")).toContain(
      "xray.uses.floor.say_every",
    );
  });

  it("names three and says how many more", () => {
    expect(someNames(["A", "B"], "en", t)).toBe("A and B");
    expect(someNames(["A", "B", "C", "D", "E"], "en", t)).toBe(
      'A, B, C, and xray.uses.side.more {"count":2}',
    );
  });
});
