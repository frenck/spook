/**
 * One automation or script, read: what it touches room by room, what it
 * does with each, and what that leans on. Names and roles only.
 */
import type {
  XrayDevice,
  XrayOverview,
} from "@spook/shared/websocket/xray-overview";
import type { XrayReach } from "@spook/shared/websocket/xray-reach";
import { describe, expect, it } from "vitest";
import type { Translate } from "../src/composables/strings";
import { entityIcon, entityIconOf } from "../src/xray-area-icons";
import {
  isPlaceId,
  placePath,
  readPlace,
  roomsInOrder,
  tracePath,
} from "../src/xray-place";
import {
  PLACE_CHIP,
  PLACE_CHIP_GAP_X,
  PLACE_MARK_GAP,
  PLACE_MARK_OVERHANG,
  PLACE_MARKS_APART,
  placeMarksWidth,
} from "../src/xray-place-layout";
import {
  changesLine,
  ghostSentence,
  headLine,
  hubLines,
  roomSentence,
  unsureSentence,
} from "../src/xray-place-words";

const t: Translate = (key, values) =>
  values ? `${key} ${JSON.stringify(values)}` : key;

const device = (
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

const overview = (): XrayOverview => ({
  floors: [
    {
      id: "up",
      name: "Upstairs",
      level: 1,
      icon: null,
      outside: false,
      position: 0,
      areas: ["bedroom"],
    },
    {
      id: "down",
      name: "Downstairs",
      level: 0,
      icon: null,
      outside: false,
      position: 1,
      areas: ["hall"],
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
      devices: ["remote", "lamp", "blinds", "clock"],
    },
    {
      id: "hall",
      name: "Hall",
      floor: "down",
      icon: null,
      outside: false,
      outside_from: null,
      devices: ["door", "lock", "lock_twin", "stick"],
    },
    {
      id: "garden",
      name: "Garden",
      floor: null,
      icon: null,
      outside: false,
      outside_from: null,
      devices: [],
    },
  ],
  devices: [
    device("stick", { name: "Zigbee stick", kind: "hub" }),
    device("router", { name: "Plug router", kind: "hub", hub: "stick" }),
    device("remote", { hub: "stick" }),
    device("lamp", { hub: "router" }),
    device("blinds", { hub: "stick" }),
    device("clock"),
    device("door", { hub: "stick" }),
    device("lock"),
    device("lock_twin", { twin_of: "lock" }),
    device("weather", { kind: "service" }),
    device("loose"),
  ],
  no_room: ["loose"],
  services: ["weather"],
  counts: {
    floors: 2,
    areas: 3,
    devices: 10,
    things: 10,
    entities: 0,
    hubs: 2,
    no_room: 1,
    services: 1,
    unavailable: 0,
    disabled: 0,
  },
});

const reach = (overrides: Partial<XrayReach> = {}): XrayReach => ({
  place: {
    kind: "automation",
    id: "automation.goodnight",
    name: "Goodnight",
    edit_url: "/config/automation/edit/1",
    off: null,
    blueprint: null,
    unsure: [],
  },
  entities: [
    {
      entity_id: "input_boolean.guests",
      device: null,
      area: null,
      known: true,
      icon: null,
      roles: ["checks"],
    },
    {
      entity_id: "light.gone",
      device: null,
      area: null,
      known: false,
      icon: null,
      roles: ["does"],
    },
  ],
  devices: {
    remote: { how: ["device"], roles: ["starts"], hubs: ["stick"] },
    lamp: { how: ["entity"], roles: ["does"], hubs: ["router", "stick"] },
    blinds: { how: ["area:bedroom"], roles: ["does"], hubs: ["stick"] },
    door: { how: ["entity"], roles: ["checks"], hubs: ["stick"] },
    lock: { how: ["entity"], roles: ["checks", "does"], hubs: [] },
    weather: { how: ["entity"], roles: ["checks"], hubs: [] },
    loose: { how: ["device"], roles: ["does"], hubs: [] },
  },
  ways: [{ kind: "area", id: "bedroom", roles: ["does"] }],
  calls: [{ id: "script.lights_off", name: "Lights off", known: true }],
  gone_named: [],
  hubs: { stick: 4, router: 1 },
  not_read: {
    unsure: [],
    disabled: {},
    dashboards_not_loaded: [],
    dashboards_drawn_by_home_assistant: [],
    devices_read_in: [],
    yaml_template_entities_read_for: [],
  },
  ...overrides,
});

const entityName = (entityId: string) => `name of ${entityId}`;

describe("one automation or script, read", () => {
  it("puts what it touches in its rooms, with how many the room has", () => {
    const reading = readPlace(reach(), overview(), entityName);

    const bedroom = reading.rooms.get("bedroom")!;
    expect(bedroom.devices.map((row) => row.device.id)).toEqual([
      "blinds",
      "lamp",
      "remote",
    ]);
    // The clock is in the room, untouched: one of four, never left out.
    expect(bedroom.of).toBe(4);
    // A twin is one thing: the lock and its twin are one of the hall's.
    expect(reading.rooms.get("hall")!.of).toBe(3);
    // No room yet is drawn, never counted as a room.
    expect(reading.rooms.get(null)!.devices[0]!.device.id).toBe("loose");
    expect(reading.roomCount).toBe(2);
    // A room it does not come to is not in what it touches.
    expect(reading.rooms.has("garden")).toBe(false);
  });

  it("keeps what the house does not draw, never dropped", () => {
    const reading = readPlace(reach(), overview(), entityName);

    expect(reading.outside.map((row) => row.device.id)).toEqual(["weather"]);
    expect(reading.loose).toEqual([
      {
        entityId: "input_boolean.guests",
        roles: ["checks"],
        known: true,
        // A helper: no icon of its domain here, and no device's either.
        icon: "i-mdi-shape-outline",
      },
      {
        entityId: "light.gone",
        roles: ["does"],
        known: false,
        icon: "i-mdi-shape-outline",
      },
    ]);
  });

  it("draws the icon somebody gave an entity without a device, else its domain's", () => {
    const given = reach();
    given.entities = [
      ...given.entities.map((entity) => ({
        ...entity,
        icon: "mdi:account-group",
      })),
      {
        entity_id: "light.porch",
        device: null,
        area: null,
        known: true,
        icon: null,
        roles: ["does"],
      },
    ];

    const reading = readPlace(given, overview(), entityName);

    expect(reading.loose.map((entity) => entity.icon)).toEqual([
      entityIconOf(
        { domain: "input_boolean", icon: "mdi:account-group" },
        "i-mdi-shape-outline",
      ),
      // One that is gone is no kind of thing, whatever it had.
      "i-mdi-shape-outline",
      entityIcon("light"),
    ]);
    expect(typeof reading.loose[0]!.icon).toBe("object");
  });

  it("tells a device reached only through a room from one named", () => {
    const reading = readPlace(reach(), overview(), entityName);
    const stepped = (id: string) =>
      reading.devices.find((row) => row.device.id === id)!.stepped;

    expect(stepped("blinds")).toBe(true);
    expect(stepped("lamp")).toBe(false);
    expect(stepped("remote")).toBe(false);
  });

  it("names what starts it and what it checks, devices first, and counts what it changes", () => {
    const reading = readPlace(reach(), overview(), entityName);

    expect(reading.named.starts).toEqual(["Remote"]);
    expect(reading.named.checks).toEqual([
      "Door",
      "Lock",
      "Weather",
      "name of input_boolean.guests",
    ]);
    // Blinds, lamp, loose, lock, and the light that is gone.
    expect(reading.changes).toBe(5);
    // The bedroom and the hall: no room yet is no room.
    expect(reading.changesRooms).toBe(2);
  });

  it("says per hub what of it is behind it, the counts the sum of the rows", () => {
    const reading = readPlace(reach(), overview(), entityName);

    expect(reading.hubs.map((hub) => [hub.id, hub.devices])).toEqual([
      ["stick", 4],
      ["router", 1],
    ]);
    expect(reading.hubs[0]!.roles).toEqual({ starts: 1, checks: 1, does: 2 });
    // The role labels of this page, a count where the names go.
    expect(hubLines(reading.hubs[0]!, t)).toEqual([
      'xray.uses.place.role.starts {"names":"1"} ' +
        'xray.uses.place.role.checks {"names":"1"} ' +
        'xray.uses.place.role.does {"names":"2"}',
      'xray.uses.place.devices {"count":4}',
    ]);
  });

  it("orders the rooms the way the house draws them", () => {
    const reading = readPlace(reach(), overview(), entityName);

    expect(
      roomsInOrder(reading, overview()).map((shown) => [
        shown.room.id,
        shown.name,
        shown.floor,
      ]),
    ).toEqual([
      ["bedroom", "Bedroom", "Upstairs"],
      ["hall", "Hall", "Downstairs"],
      [null, null, null],
    ]);
  });
});

describe("its words", () => {
  it("never puts a count inside a sentence", () => {
    const reading = readPlace(reach(), overview(), entityName);

    expect(headLine(reading, t)).toBe(
      'xray.uses.place.devices {"count":7} xray.uses.place.rooms {"count":2}',
    );
    expect(changesLine(reading, t)).toBe(
      'xray.uses.place.things {"count":5} xray.uses.place.rooms {"count":2}',
    );
  });

  it("says what it does in a room, a sentence per role, by name", () => {
    const reading = readPlace(reach(), overview(), entityName);

    expect(roomSentence(reading.rooms.get("bedroom")!, "en", t)).toBe(
      'xray.uses.place.role.starts {"names":"Remote"} ' +
        'xray.uses.place.role.does {"names":"Blinds and Lamp"}',
    );
  });

  it("says how much talks through its busiest hub, in the bands of a hub's page", () => {
    const reading = readPlace(reach(), overview(), entityName);

    // Four of seven: more than half.
    expect(ghostSentence(reading, (hub) => hub.id, t)).toBe(
      'xray.uses.place.say.most {"device":"stick"}',
    );
    const lonely = readPlace(reach({ hubs: {} }), overview(), entityName);
    expect(ghostSentence(lonely, (hub) => hub.id, t)).toBe(
      "xray.uses.place.say.no_hub",
    );
    const empty = readPlace(
      reach({ devices: {}, entities: [], hubs: {} }),
      overview(),
      entityName,
    );
    expect(ghostSentence(empty, (hub) => hub.id, t)).toBe(
      "xray.uses.place.say.nothing",
    );
    // Only a helper, no device: something it names, so not nothing.
    const helperOnly = readPlace(
      reach({ devices: {}, hubs: {} }),
      overview(),
      entityName,
    );
    expect(ghostSentence(helperOnly, (hub) => hub.id, t)).toBe(
      "xray.uses.place.say.no_hub",
    );
  });

  it("says every device, not most, when all it touches talks through one hub", () => {
    const one = (hubs: Record<string, number>, onStick: string[]) =>
      readPlace(
        reach({
          entities: [],
          devices: Object.fromEntries(
            ["remote", "blinds", "door"].map((id) => [
              id,
              {
                how: ["entity"],
                roles: ["does"],
                hubs: onStick.includes(id) ? ["stick"] : [],
              },
            ]),
          ) as XrayReach["devices"],
          hubs,
        }),
        overview(),
        entityName,
      );

    // Three of three: every one of them.
    expect(
      ghostSentence(
        one({ stick: 3 }, ["remote", "blinds", "door"]),
        (hub) => hub.id,
        t,
      ),
    ).toBe('xray.uses.place.say.all {"device":"stick"}');
    // Two of three, one short of all: still most.
    expect(
      ghostSentence(
        one({ stick: 2 }, ["remote", "blinds"]),
        (hub) => hub.id,
        t,
      ),
    ).toBe('xray.uses.place.say.most {"device":"stick"}');
  });

  it("says each doubt it knows, and one plain line for any other", () => {
    expect(unsureSentence("calls_worked_out", t)).toBe(
      "xray.uses.place.unsure.calls_worked_out",
    );
    expect(unsureSentence("something_new", t)).toBe(
      "xray.uses.place.unsure.other",
    );
  });
});

describe("its icons", () => {
  it("leaves room between two icons for every mark of both", () => {
    // Where the marks of an icon lie: past its right edge, and with every
    // role, back past its left edge.
    const marks = (left: number, roles: number) => {
      const right = left + PLACE_CHIP + PLACE_MARK_OVERHANG;
      return { left: right - placeMarksWidth(roles), right };
    };
    const first = marks(0, 3);
    const second = marks(PLACE_CHIP + PLACE_CHIP_GAP_X, 3);

    // A light it starts on, checks and changes, beside another: apart, so
    // each reads as its own, not as one row of six.
    expect(second.left - first.right).toBeGreaterThanOrEqual(PLACE_MARKS_APART);
    expect(PLACE_MARKS_APART).toBeGreaterThan(PLACE_MARK_GAP);
  });
});

describe("its addresses", () => {
  it("has a page for an automation or a script only", () => {
    expect(isPlaceId("automation.goodnight")).toBe(true);
    expect(isPlaceId("script.lights_off")).toBe(true);
    expect(isPlaceId("scene.evening")).toBe(false);
    expect(placePath("automation.goodnight")).toBe(
      "/xray/place/automation.goodnight",
    );
  });

  it("opens a last run only where Home Assistant keeps one", () => {
    expect(tracePath("automation", "1700000000")).toBe(
      "/config/automation/trace/1700000000",
    );
    expect(tracePath("script", "lights_off")).toBe(
      "/config/script/trace/lights_off",
    );
    // An automation from YAML without an `id` keeps no traces.
    expect(tracePath("automation", undefined)).toBeUndefined();
  });
});

describe("a twin it reaches", () => {
  it("is drawn as what its twin says it is, counted once", () => {
    // The lock says nothing of what it is; its twin is a lock. The row is
    // the lock's, with the twin's word for what it is.
    const home = overview();
    const twinned: XrayOverview = {
      ...home,
      devices: home.devices.map((each) =>
        each.id === "lock_twin"
          ? { ...each, domain: "binary_sensor", device_class: "lock" }
          : each,
      ),
    };

    const reading = readPlace(reach(), twinned, entityName);

    const hall = reading.rooms.get("hall")!;
    expect(hall.of).toBe(
      readPlace(reach(), home, entityName).rooms.get("hall")!.of,
    );
    expect(
      hall.devices.find((row) => row.device.id === "lock")!.device,
    ).toMatchObject({
      name: "Lock",
      twin_of: null,
      domain: "binary_sensor",
      device_class: "lock",
    });
  });
});
