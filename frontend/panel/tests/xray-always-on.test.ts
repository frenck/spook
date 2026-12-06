/**
 * Always on, read for the page and said in words: which device goes in
 * which list, and every reason I give for no number.
 */
import type {
  XrayAlwaysOn,
  XrayAlwaysOnAnswer,
  XrayAlwaysOnDevice,
  XrayAlwaysOnReason,
} from "@spook/shared/websocket/xray-always-on";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import type { Translate } from "../src/composables/strings";
import { readHome } from "../src/xray";
import { foldSmall, readAlwaysOnHome } from "../src/xray-always-on";
import {
  dayText,
  deviceRow,
  deviceRowPieces,
  homeGhost,
  homeParts,
  kwhADayText,
  partsText,
  reasonSentence,
  roomDeviceWords,
  roomGhost,
  roomLead,
  roomWords,
} from "../src/xray-always-on-words";
import { xrayOverview } from "./home-assistant";

const t: Translate = (key, values) =>
  values ? `<${key} ${JSON.stringify(values)}>` : `<${key}>`;

const device = (id: string): XrayDevice => ({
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
  twin_of: null,
});

const answer = (
  watts: number | null,
  overrides: Partial<XrayAlwaysOnAnswer> = {},
): XrayAlwaysOnAnswer => ({
  watts,
  kwh_a_day: watts === null ? null : Math.round(watts * 24) / 1000,
  lows: [],
  reason: null,
  from: null,
  ...overrides,
});

const alwaysOnDevice = (
  id: string,
  area: string,
  watts: number | null,
  overrides: Partial<XrayAlwaysOnDevice> = {},
): XrayAlwaysOnDevice => ({
  device: id,
  area,
  meant_on: false,
  estimated: false,
  ...answer(watts),
  ...overrides,
});

const meter = (id: string, area: string): XrayEnergy["meters"][number] => ({
  energy: `sensor.${id}_energy`,
  power: null,
  name: null,
  included_in: null,
  energy_only: true,
  minus_now: [],
  device: id,
  area,
});

const ENERGY: XrayEnergy = {
  set_up: true,
  sources: [
    {
      type: "battery",
      name: null,
      power: null,
      power_flows: {},
      energy: {
        from_battery: "sensor.battery_out",
        to_battery: "sensor.battery_in",
      },
      device: null,
      area: null,
    },
  ],
  meters: [
    meter("media", "living"),
    meter("fridge", "kitchen"),
    meter("pump", "garden"),
    meter("plug", "living"),
  ],
  sensors: [],
  devices: {
    media: { its_power: [], energy: ["sensor.media_energy"] },
    fridge: { its_power: [], energy: ["sensor.fridge_energy"] },
    pump: { its_power: [], energy: ["sensor.pump_energy"] },
    plug: { its_power: [], energy: ["sensor.plug_energy"] },
  },
};

const OVERVIEW = xrayOverview({
  floors: [],
  areas: [
    {
      id: "living",
      name: "Living room",
      floor: null,
      icon: null,
      devices: ["media", "plug", "lamp"],
    },
    {
      id: "kitchen",
      name: "Kitchen",
      floor: null,
      icon: null,
      devices: ["fridge"],
    },
    {
      id: "garden",
      name: "Garden",
      floor: null,
      icon: null,
      devices: ["pump"],
    },
    { id: "hall", name: "Hall", floor: null, icon: null, devices: ["bell"] },
  ],
  devices: ["media", "plug", "lamp", "fridge", "pump", "bell"].map(device),
});

const ALWAYS_ON: XrayAlwaysOn = {
  set_up: true,
  statistics: true,
  days: [],
  home: answer(310),
  home_missing: [],
  placed: 182,
  not_placed: 128,
  part_missing: false,
  without_number: [],
  rooms: [
    { area: "living", part_missing: false, ...answer(58) },
    { area: "kitchen", part_missing: false, ...answer(25) },
    {
      area: "garden",
      part_missing: false,
      ...answer(null, { reason: "unsteady" }),
    },
  ],
  devices: [
    alwaysOnDevice("media", "living", 42),
    alwaysOnDevice("plug", "living", 0),
    alwaysOnDevice("pump", "garden", null, { reason: "unsteady" }),
    alwaysOnDevice("fridge", "kitchen", 25, { meant_on: true }),
  ],
};

const read = (always: XrayAlwaysOn = ALWAYS_ON) =>
  readAlwaysOnHome(readHome(OVERVIEW), OVERVIEW, ENERGY, always);

describe("reading Always on", () => {
  it("lists what is always on, what is meant to be, and what cannot tell", () => {
    const reading = read();

    expect(reading.alwaysOn.map((each) => each.id)).toEqual(["media"]);
    expect(reading.meantOn.map((each) => each.id)).toEqual(["fridge"]);
    expect(reading.cannotTell.map((each) => each.id)).toEqual(["pump"]);
    // A plug at 0 W is not always on: in no list, still a device.
    expect(reading.devices.get("plug")?.watts).toBe(0);
    expect(reading.alwaysOn[0]!.area).toBe("Living room");
  });

  it("gives each room its share of the home, and its unsure squares", () => {
    const reading = read();

    expect(reading.rooms.get("living")!.share).toBeCloseTo(58 / 310);
    expect(reading.rooms.get("garden")!.reason).toBe("unsteady");
    expect([...reading.rooms.get("garden")!.cannotTell]).toEqual(["pump"]);
    expect(reading.rooms.get("hall")!.room.nothing).toBe(true);
    expect(reading.nothing.map((area) => area.id)).toEqual(["hall"]);
  });

  it("has no share when the home has no number", () => {
    const reading = read({
      ...ALWAYS_ON,
      home: answer(null, { reason: "home_parts_missing" }),
    });

    expect(reading.rooms.get("living")!.share).toBeNull();
    expect(reading.rooms.get("living")!.watts).toBe(58);
  });
});

describe("Always on in words", () => {
  const options = { from: null, parts: [], language: "en" };

  it.each([
    "no_settings",
    "no_statistics",
    "gaps",
    "unsteady",
    "coarse",
    "goes_down",
  ] satisfies XrayAlwaysOnReason[])("says %s in its own words", (reason) => {
    expect(reasonSentence(reason, options, t)).toBe(
      `<xray.energy.always_on.reason.${reason}>`,
    );
  });

  it("says from which day a new meter can tell", () => {
    expect(
      reasonSentence("too_new", { ...options, from: "2026-12-08" }, t),
    ).toBe(
      '<xray.energy.always_on.reason.too_new {"date":"Tuesday, December 8"}>',
    );
    expect(reasonSentence("too_new", options, t)).toBe(
      "<xray.energy.always_on.reason.too_new_no_date>",
    );
  });

  it("names the parts of the home it misses hours of, in one sentence", () => {
    expect(
      reasonSentence(
        "home_parts_missing",
        { ...options, parts: ["the battery"] },
        t,
      ),
    ).toBe(
      '<xray.energy.always_on.reason.home_parts_missing {"parts":"the battery"}>',
    );
    expect(
      reasonSentence(
        "home_parts_missing",
        { ...options, parts: ["the sun", "the battery"] },
        t,
      ),
    ).toBe(
      '<xray.energy.always_on.reason.home_parts_missing {"parts":"the sun and the battery"}>',
    );
  });

  it("lists parts the way the language does", () => {
    expect(partsText(["the sun"], "en")).toBe("the sun");
    expect(partsText(["the sun", "the battery"], "en")).toBe(
      "the sun and the battery",
    );
    expect(partsText(["the grid", "the sun", "the battery"], "en")).toBe(
      "the grid, the sun, and the battery",
    );
    expect(partsText(["de zon", "de batterij"], "nl")).toBe(
      "de zon en de batterij",
    );
  });

  it("names a part in lower case, or by the name it was given", () => {
    const sources = [
      ...ENERGY.sources,
      {
        type: "solar" as const,
        name: "Roof panels",
        power: null,
        power_flows: {},
        energy: { solar: "sensor.roof_energy" },
        device: null,
        area: null,
      },
    ];

    expect(
      homeParts(
        {
          homeMissing: [
            "sensor.battery_out",
            "sensor.battery_in",
            "sensor.roof_energy",
            "sensor.unknown",
          ],
        },
        sources,
        t,
      ),
    ).toEqual([
      "<xray.energy.always_on.part.battery>",
      "Roof panels",
      "sensor.unknown",
    ]);
  });

  it("reads a date as the day it is, in every time zone", () => {
    expect(dayText("2026-12-08", "en")).toBe("Tuesday, December 8");
  });

  it("says under 0.1 kWh a day, not 0.0", () => {
    expect(kwhADayText(0.05, "en", t)).toBe(
      "<xray.energy.always_on.under_tenth>",
    );
    expect(kwhADayText(1.008, "en", t)).toBe(
      '<xray.energy.always_on.kwh_a_day {"value":"1.0"}>',
    );
  });

  it("says a device row by its list", () => {
    const reading = read();

    expect(deviceRow(reading.alwaysOn[0]!, "en", t)).toBe(
      '<xray.energy.always_on.device_row {"watts":"42 W","kwh":"<xray.energy.always_on.kwh_a_day {\\"value\\":\\"1.0\\"}>"}>',
    );
    expect(deviceRow(reading.meantOn[0]!, "en", t)).toBe(
      '<xray.energy.always_on.meant_row {"watts":"25 W"}>',
    );
    expect(deviceRow(reading.cannotTell[0]!, "en", t)).toBe(
      "<xray.energy.always_on.reason.unsteady>",
    );
  });

  it("puts the watts of a row apart, to draw them in the colour", () => {
    const reading = read();
    const real: Translate = (key, values) =>
      key === "xray.energy.always_on.meant_row"
        ? `${values?.watts}. You told me it belongs on.`
        : key;

    expect(deviceRowPieces(reading.meantOn[0]!, "en", real)).toEqual([
      { text: "25 W", watts: true },
      { text: ". You told me it belongs on." },
    ]);
    // A reason has no watts to draw.
    expect(deviceRowPieces(reading.cannotTell[0]!, "en", real)).toEqual([
      { text: "xray.energy.always_on.reason.unsteady" },
    ]);
  });

  it("says a room that cannot tell at its foot, in orange", () => {
    const garden = roomWords(
      read().rooms.get("garden")!,
      "Garden",
      true,
      "en",
      t,
    );

    expect(garden.amount).toBeUndefined();
    expect(garden.foot).toEqual({
      text: '<xray.energy.always_on.tile.cannot_tell {"reason":"<xray.energy.always_on.reason.unsteady>"}>',
      tone: "warn",
    });
  });

  it("says what it can place when no device can be named", () => {
    // A meter on no device places watts, and has no name to give.
    const placed = read({ ...ALWAYS_ON, devices: [] });
    expect(homeGhost(placed, [], "en", t, [])).toBe(
      '<xray.energy.always_on.say_placed {"watts":"182 W"}>',
    );

    const nothing = read({ ...ALWAYS_ON, placed: 0, devices: [] });
    expect(homeGhost(nothing, [], "en", t, [])).toBe(
      "<xray.energy.always_on.say_none>",
    );
  });

  it("says nothing always on for a room of 0 W", () => {
    const reading = read({
      ...ALWAYS_ON,
      rooms: [{ area: "living", part_missing: false, ...answer(0) }],
    });
    const living = roomWords(
      reading.rooms.get("living")!,
      "Living room",
      true,
      "en",
      t,
    );

    expect(living.line).toBe("<xray.energy.always_on.tile.nothing_on>");
    expect(living.amount).toEqual({ number: "0", unit: "W" });
  });

  it("says a part is missing beside a room's number, never at least", () => {
    const reading = read({
      ...ALWAYS_ON,
      rooms: [{ area: "living", part_missing: true, ...answer(58) }],
    });
    const living = roomWords(
      reading.rooms.get("living")!,
      "Living room",
      true,
      "en",
      t,
    );

    expect(living.amount).toEqual({ number: "58", unit: "W" });
    expect(living.line).toBe(
      '<xray.energy.always_on.tile.line_part_missing {"kwh":"<xray.energy.always_on.kwh_a_day {\\"value\\":\\"1.4\\"}>"}>',
    );
    expect(living.label).not.toContain("at_least");
  });

  it("never leaves a tile open", () => {
    // Counted, 0 W with a part missing: its meters that can tell are off,
    // the rest cannot tell yet. That says nothing: it cannot tell either.
    const unsure = read({
      ...ALWAYS_ON,
      rooms: [{ area: "garden", part_missing: true, ...answer(0) }],
    });
    // Its number goes, its missing part stays.
    expect(unsure.rooms.get("garden")!.partMissing).toBe(true);
    const garden = roomWords(
      unsure.rooms.get("garden")!,
      "Garden",
      true,
      "en",
      t,
    );
    expect(garden.amount).toBeUndefined();
    expect(garden.foot).toEqual({
      text: '<xray.energy.always_on.tile.cannot_tell {"reason":"<xray.energy.always_on.tile.cannot_tell_count {\\"count\\":1}>"}>',
      tone: "warn",
    });

    // Counted, and no answer for it at all.
    const silent = read({ ...ALWAYS_ON, rooms: [], devices: [] });
    const kitchen = roomWords(
      silent.rooms.get("kitchen")!,
      "Kitchen",
      true,
      "en",
      t,
    );
    expect(kitchen.amount).toBeUndefined();
    expect(kitchen.foot).toEqual({
      text: "<xray.energy.always_on.room.tile_cannot_tell>",
      tone: "warn",
    });

    // Measures, but the energy dashboard counts nothing there.
    const measuring: XrayEnergy = {
      ...ENERGY,
      devices: {
        ...ENERGY.devices,
        bell: { its_power: ["sensor.bell_power"], energy: [] },
      },
    };
    const hall = roomWords(
      readAlwaysOnHome(
        readHome(OVERVIEW),
        OVERVIEW,
        measuring,
        ALWAYS_ON,
      ).rooms.get("hall")!,
      "Hall",
      true,
      "en",
      t,
    );
    expect(hall.amount).toBeUndefined();
    expect(hall.line).toBe("<xray.energy.always_on.tile.not_counted>");
  });

  describe("the ghost beside a room", () => {
    const kitchen = (devices: XrayAlwaysOnDevice[], watts = 27) => {
      const reading = read({
        ...ALWAYS_ON,
        rooms: [{ area: "kitchen", part_missing: false, ...answer(watts) }],
        devices,
      });
      return roomGhost(
        reading.rooms.get("kitchen")!,
        [...reading.devices.values()].filter(
          (each) => each.areaId === "kitchen",
        ),
        "en",
        t,
      );
    };

    it("names the biggest one, and says when it belongs on", () => {
      expect(
        kitchen([
          alwaysOnDevice("pump", "kitchen", 2),
          alwaysOnDevice("fridge", "kitchen", 25, { meant_on: true }),
        ]),
      ).toBe(
        '<xray.energy.always_on.room.say_most_meant {"device":"Fridge","watts":"25 W"}> <xray.energy.always_on.say_next {"device":"Pump","watts":"2 W"}>',
      );
    });

    it("names only the one that belongs on when it is the only one", () => {
      expect(
        kitchen([alwaysOnDevice("fridge", "kitchen", 25, { meant_on: true })]),
      ).toBe(
        '<xray.energy.always_on.room.say_most_meant {"device":"Fridge","watts":"25 W"}>',
      );
    });

    it("gives the room's number when no device there has one", () => {
      // An energy helper on no device counts in the room, not in the list.
      expect(kitchen([])).toBe(
        '<xray.energy.always_on.room.say_value {"watts":"27 W"}>',
      );
      expect(kitchen([], 0)).toBe("<xray.energy.always_on.room.say_zero>");
    });

    it("names the biggest one when nobody said it belongs on", () => {
      expect(
        kitchen([
          alwaysOnDevice("pump", "kitchen", 30),
          alwaysOnDevice("fridge", "kitchen", 25, { meant_on: true }),
        ]),
      ).toBe(
        '<xray.energy.always_on.room.say_most {"device":"Pump","watts":"30 W"}>',
      );
    });
  });

  it("says a device in a room: always on, meant to be, or unsure", () => {
    const reading = read();

    const media = roomDeviceWords(
      "Media",
      "counted",
      reading.devices.get("media"),
      "en",
      t,
    );
    expect(media.always).toBe(true);
    expect(media.value).toBe(
      '<xray.energy.always_on.room.tile_value {"watts":"42 W"}>',
    );

    const fridge = roomDeviceWords(
      "Fridge",
      "counted",
      reading.devices.get("fridge"),
      "en",
      t,
    );
    expect(fridge.always).toBe(false);
    expect(fridge.sub).toBe("<xray.energy.always_on.room.tile_meant>");

    const pump = roomDeviceWords(
      "Pump",
      "counted",
      reading.devices.get("pump"),
      "en",
      t,
    );
    expect(pump.unsure).toBe(true);
    expect(pump.label).toContain("<xray.energy.always_on.reason.unsteady>");

    // Counted, and no answer for it yet: not a confirmed 0 W.
    const fresh = roomDeviceWords("New plug", "counted", undefined, "en", t);
    expect(fresh.sub).toBe("<xray.energy.always_on.room.tile_cannot_tell>");
    expect(fresh.value).toBeUndefined();

    const lamp = roomDeviceWords("Lamp", "nothing", undefined, "en", t);
    expect(lamp.sub).toBe("<xray.energy.room.tile.nothing>");
  });
});

describe("PowerCalc's numbers", () => {
  /** The media cabinet's counted energy is PowerCalc's, the plug's real. */
  const energy: XrayEnergy = {
    ...ENERGY,
    sensors: ["media", "plug"].map((id) => ({
      entity_id: `sensor.${id}_energy`,
      kind: "energy" as const,
      device: id,
      area: "living",
      counted: true,
      source: false,
      statistics: true,
      estimated: id === "media",
    })),
  };
  const reading = readAlwaysOnHome(readHome(OVERVIEW), OVERVIEW, energy, {
    ...ALWAYS_ON,
    devices: ALWAYS_ON.devices.map((device) =>
      device.device === "media" ? { ...device, estimated: true } : device,
    ),
  });
  const living = reading.rooms.get("living")!;

  it("counts measured and estimated apart, never one as the other", () => {
    expect(roomLead(living, t)).toBe(
      '<xray.energy.always_on.room.lead_estimated {"measured":1,"devices":3,"estimated":1}>',
    );
    expect(roomWords(living, "Living room", true, "en", t).foot.text).toBe(
      '<xray.energy.tile.measured_estimated {"measured":1,"devices":3,"estimated":1}>',
    );
  });

  it("reads as it always did without an estimate", () => {
    expect(roomLead(read().rooms.get("living")!, t)).toBe(
      '<xray.energy.always_on.room.lead {"measured":2,"devices":3}>',
    );
  });

  it("says a device row is PowerCalc's estimate", () => {
    expect(deviceRow(reading.alwaysOn[0]!, "en", t)).toBe(
      '<xray.energy.always_on.device_row {"watts":"42 W","kwh":"<xray.energy.always_on.kwh_a_day {\\"value\\":\\"1.0\\"}>"}> <xray.energy.always_on.estimated_row>',
    );
  });
});

describe("an unsteady one", () => {
  it("says how far its lowest hour moves, from the lows of the week", () => {
    expect(
      reasonSentence(
        "unsteady",
        { from: null, parts: [], language: "en", lows: [3, null, 61, 0] },
        t,
      ),
    ).toBe(
      '<xray.energy.always_on.reason.unsteady_range {"low":"0 W","high":"61 W"}>',
    );
  });

  it("says it plainly with fewer than two lows", () => {
    expect(
      reasonSentence(
        "unsteady",
        { from: null, parts: [], language: "en", lows: [null, 4] },
        t,
      ),
    ).toBe("<xray.energy.always_on.reason.unsteady>");
  });
});

describe("folding the small ones", () => {
  const of = (...watts: number[]) =>
    watts.map((each, index) => ({
      ...read().alwaysOn[0]!,
      id: `d${index}`,
      watts: each,
    }));

  it("shows every one of 20 W or more, and at least three", () => {
    expect(foldSmall(of(42, 31, 29, 25, 6, 1)).shown).toHaveLength(4);
    expect(foldSmall(of(42, 6, 4, 3, 1)).shown).toHaveLength(3);
  });

  it("folds only two or more", () => {
    expect(foldSmall(of(42, 31, 29, 6)).folded).toHaveLength(0);
    expect(foldSmall(of(42, 31, 29, 6, 1)).folded).toHaveLength(2);
  });
});
