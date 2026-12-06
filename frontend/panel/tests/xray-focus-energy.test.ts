/**
 * One device through the Energy lens on its focus page: how the energy
 * settings count it, what it uses, gives or reads, and its hours today.
 */
import type { HassEntity } from "@spook/shared/hass";
import type {
  XrayEnergy,
  XrayEnergyMeter,
  XrayEnergySensor,
} from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import type { PowerHour } from "@spook/shared/websocket/recorder-statistics";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import {
  focusCounting,
  hasAlwaysOn,
  hasToday,
  measuresPower,
  readFocusEnergy,
  readHours,
} from "../src/xray-focus-energy";
import { xrayOverview } from "./home-assistant";

const overviewDevice = (
  id: string,
  twinOf: string | null = null,
): XrayDevice => ({
  id,
  name: id === "group" ? "Attic group" : id,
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
  twin_of: twinOf,
});

const meter = (
  energy: string,
  device: string,
  overrides: Partial<XrayEnergyMeter> = {},
): XrayEnergyMeter => ({
  energy,
  power: null,
  name: null,
  included_in: null,
  energy_only: false,
  minus_now: [],
  device,
  area: "laundry",
  ...overrides,
});

const sensor = (
  entityId: string,
  device: string,
  overrides: Partial<XrayEnergySensor> = {},
): XrayEnergySensor => ({
  entity_id: entityId,
  kind: "power",
  device,
  area: "laundry",
  counted: true,
  source: false,
  statistics: true,
  estimated: false,
  ...overrides,
});

const power = (entityId: string, state: string): HassEntity => ({
  entity_id: entityId,
  state,
  attributes: { unit_of_measurement: "W", device_class: "power" },
  last_changed: "2026-12-05T13:20:00Z",
  last_updated: "2026-12-05T13:20:00Z",
});

/**
 * The washer: a plug seen by two integrations, its meter on the Tasmota
 * twin, part of the attic group's meter. A strip with two meters, each
 * with power. A boiler measuring energy only. A stove whose heat no
 * energy settings count. Solar panels and a battery, sources both.
 */
const ENERGY: XrayEnergy = {
  set_up: true,
  sources: [
    {
      type: "solar",
      name: null,
      power: "sensor.solar_power",
      power_flows: {},
      energy: { from_solar: "sensor.solar_energy" },
      device: "inverter",
      area: "attic",
    },
    {
      type: "battery",
      name: null,
      power: "sensor.battery_power",
      power_flows: {},
      energy: {},
      device: "battery",
      area: "attic",
    },
  ],
  meters: [
    meter("sensor.group_energy", "group", {
      power: "sensor.group_power",
      area: "attic",
    }),
    meter("sensor.washer_energy", "washer_tasmota", {
      power: "sensor.washer_power",
      name: "Washing machine",
      included_in: "sensor.group_energy",
    }),
    meter("sensor.strip_one_energy", "strip", { power: "sensor.strip_one" }),
    meter("sensor.strip_two_energy", "strip", { power: "sensor.strip_two" }),
    meter("sensor.boiler_energy", "boiler", { energy_only: true }),
  ],
  sensors: [
    sensor("sensor.group_power", "group", { area: "attic" }),
    sensor("sensor.washer_power", "washer_tasmota"),
    sensor("sensor.strip_one", "strip"),
    sensor("sensor.strip_two", "strip"),
    sensor("sensor.stove_power", "stove", { counted: false }),
    sensor("sensor.solar_power", "inverter", {
      counted: false,
      source: true,
    }),
    sensor("sensor.battery_power", "battery", {
      counted: false,
      source: true,
    }),
  ],
  devices: {
    group: { its_power: ["sensor.group_power"], energy: [] },
    washer_tasmota: { its_power: ["sensor.washer_power"], energy: [] },
    strip: { its_power: ["sensor.strip_one", "sensor.strip_two"], energy: [] },
    stove: { its_power: ["sensor.stove_power"], energy: [] },
  },
};

const overview = xrayOverview({
  areas: [
    {
      id: "laundry",
      name: "Laundry",
      floor: null,
      icon: null,
      devices: ["washer", "washer_tasmota", "strip", "boiler", "stove"],
    },
    {
      id: "attic",
      name: "Attic",
      floor: null,
      icon: null,
      devices: ["group", "inverter", "battery"],
    },
  ],
  devices: [
    overviewDevice("group"),
    overviewDevice("washer"),
    overviewDevice("washer_tasmota", "washer"),
    overviewDevice("strip"),
    overviewDevice("boiler"),
    overviewDevice("stove"),
    overviewDevice("inverter"),
    overviewDevice("battery"),
    overviewDevice("lamp"),
  ],
});

const STATES = {
  "sensor.group_power": power("sensor.group_power", "900"),
  "sensor.washer_power": power("sensor.washer_power", "640"),
  "sensor.strip_one": power("sensor.strip_one", "20"),
  "sensor.strip_two": power("sensor.strip_two", "30"),
  "sensor.stove_power": power("sensor.stove_power", "2400"),
  "sensor.solar_power": power("sensor.solar_power", "1500"),
  "sensor.battery_power": power("sensor.battery_power", "-700"),
};

const TODAY: XrayEnergyToday = {
  set_up: true,
  statistics: true,
  since: "2026-12-05T00:00:00+01:00",
  until: "2026-12-05T12:15:00Z",
  home: 9,
  home_missing: [],
  placed: 5,
  placed_at_least: false,
  not_placed: 4,
  over: false,
  meters: {},
  areas: [],
  devices: {
    washer: { kwh: 1.9, at_least: false, name: "Washing machine" },
    boiler: { kwh: 3.2, at_least: false, name: null },
  },
  sensors: {},
} as unknown as XrayEnergyToday;

const read = (device: string, today?: XrayEnergyToday) =>
  readFocusEnergy(device, overview, ENERGY, STATES, today);

describe("PowerCalc's numbers", () => {
  /** The strip's counted power is PowerCalc's; the washer's real. */
  const withEstimates = (realBeside: boolean): XrayEnergy => ({
    ...ENERGY,
    sensors: [
      ...ENERGY.sensors.map((each) =>
        each.device === "strip" ? { ...each, estimated: true } : each,
      ),
      // A real meter beside the strip, that the energy settings leave out.
      ...(realBeside
        ? [sensor("sensor.strip_real", "strip", { counted: false })]
        : []),
    ],
  });
  const readWith = (energy: XrayEnergy, device: string) =>
    readFocusEnergy(device, overview, energy, STATES)!;

  it("says nothing measures a device only PowerCalc has a number for", () => {
    expect(readWith(withEstimates(false), "strip")).toMatchObject({
      estimated: true,
      measured: false,
    });
  });

  it("knows a real meter beside it measures, even when PowerCalc's counts", () => {
    expect(readWith(withEstimates(true), "strip")).toMatchObject({
      estimated: true,
      measured: true,
    });
  });

  it("calls a real meter's number no estimate", () => {
    expect(readWith(withEstimates(false), "washer")).toMatchObject({
      estimated: false,
      measured: true,
      powerSensorEstimated: false,
    });
  });

  it("says its hours are estimates when its one power sensor is PowerCalc's", () => {
    const energy: XrayEnergy = {
      ...ENERGY,
      sensors: ENERGY.sensors.map((each) =>
        each.entity_id === "sensor.washer_power"
          ? { ...each, estimated: true }
          : each,
      ),
    };

    expect(readWith(energy, "washer")).toMatchObject({
      powerSensor: "sensor.washer_power",
      powerSensorEstimated: true,
    });
  });
});

describe("how the energy settings count a device", () => {
  it("names its meter and the one it counts in, from its twin too", () => {
    for (const id of ["washer", "washer_tasmota"]) {
      expect(focusCounting(id, overview, ENERGY)).toEqual({
        role: "counted",
        countedAs: "Washing machine",
        partOf: {
          energy: "sensor.group_energy",
          name: "Attic group",
          area: "attic",
        },
      });
    }
  });

  it("is never part of its own meter, kept by a helper on its sensor", () => {
    // A helper in no device adds up what the heater's own sensor says; the
    // heater's plug meter is inside that one.
    const energy: XrayEnergy = {
      ...ENERGY,
      meters: [
        ...ENERGY.meters,
        meter("sensor.heater_total_energy", "heater", {
          device: null,
          power: "sensor.heater_total",
        }),
        meter("sensor.heater_energy", "heater", {
          included_in: "sensor.heater_total_energy",
        }),
      ],
      sensors: [...ENERGY.sensors, sensor("sensor.heater_total", "heater")],
    };

    expect(focusCounting("heater", overview, energy)?.partOf).toBeNull();
  });

  it("knows a source, and a sensor no settings count", () => {
    expect(focusCounting("inverter", overview, ENERGY)?.role).toBe("source");
    expect(focusCounting("stove", overview, ENERGY)?.role).toBe("not_counted");
  });

  it("reads a source also set up as an individual device as the source", () => {
    // The solar panels' statistic as a device too: by the sensor's source
    // flag, and by the name the source gives it, without a sensor read.
    const byFlag: XrayEnergy = {
      ...ENERGY,
      meters: [
        ...ENERGY.meters,
        meter("sensor.solar_energy", "inverter", {
          power: "sensor.solar_power",
        }),
      ],
    };
    const byName: XrayEnergy = {
      ...ENERGY,
      meters: [...ENERGY.meters, meter("sensor.solar_energy", "inverter")],
    };

    for (const energy of [byFlag, byName]) {
      expect(focusCounting("inverter", overview, energy)).toEqual({
        role: "source",
        countedAs: null,
        partOf: null,
      });
      expect(hasToday("inverter", overview, energy)).toBe(false);
      expect(
        readFocusEnergy("inverter", overview, energy, STATES)?.now,
      ).toMatchObject({ role: "source", value: 1500 });
    }
  });

  it("counts a consumption statistic paired with a source's power today, not now", () => {
    // The heater's own energy statistic, with the solar panels' power
    // sensor as its power: the backend counts its energy today, and its
    // power never.
    const energy: XrayEnergy = {
      ...ENERGY,
      meters: [
        ...ENERGY.meters,
        meter("sensor.heater_energy", "heater", {
          power: "sensor.solar_power",
        }),
      ],
    };
    const today = {
      ...TODAY,
      devices: { heater: { kwh: 2.4, at_least: false, name: null } },
    } as unknown as XrayEnergyToday;

    expect(focusCounting("heater", overview, energy)?.role).toBe("counted");
    expect(hasToday("heater", overview, energy)).toBe(true);
    const reading = readFocusEnergy("heater", overview, energy, STATES, today)!;
    expect(reading.today).toMatchObject({ role: "counted", value: 2.4 });
    expect(reading.now).toMatchObject({ value: null, energyOnly: true });
    expect(reading.powerSensor).toBeNull();
    // The solar panels' device stays the source: the heater's meter is
    // not its.
    expect(focusCounting("inverter", overview, energy)?.role).toBe("source");
  });

  it("reads a device with a source's other sensor as that source", () => {
    // The solar panels are placed on the inverter, by their power; their
    // energy sensor sits on another device, which is the panels' too.
    const energy: XrayEnergy = {
      ...ENERGY,
      meters: [
        ...ENERGY.meters,
        meter("sensor.solar_energy", "solar_meter", { area: "attic" }),
      ],
      sensors: [
        ...ENERGY.sensors,
        sensor("sensor.solar_energy", "solar_meter", {
          kind: "energy",
          area: "attic",
          counted: false,
          source: true,
        }),
      ],
    };

    expect(focusCounting("solar_meter", overview, energy)?.role).toBe("source");
    expect(
      readFocusEnergy("solar_meter", overview, energy, STATES)?.now,
    ).toMatchObject({ role: "source", value: 1500 });
  });

  it("reads a source's meter on a device as that source, its sensor disabled", () => {
    // The solar energy statistic as a device too, on its own meter
    // device, its sensor disabled: in no sensor, but the meter has the
    // device.
    const energy: XrayEnergy = {
      ...ENERGY,
      meters: [
        ...ENERGY.meters,
        meter("sensor.solar_energy", "solar_meter", { area: "attic" }),
      ],
    };

    expect(focusCounting("solar_meter", overview, energy)?.role).toBe("source");
    expect(
      readFocusEnergy("solar_meter", overview, energy, STATES)?.now,
    ).toMatchObject({ role: "source", value: 1500 });
  });

  it("has no block for a device that measures nothing", () => {
    expect(focusCounting("lamp", overview, ENERGY)).toBeUndefined();
    expect(read("lamp")).toBeUndefined();
  });

  it("has no block at all without energy settings", () => {
    const none = { ...ENERGY, set_up: false };
    expect(focusCounting("washer", overview, none)).toBeUndefined();
    expect(readFocusEnergy("washer", overview, none, STATES)).toBeUndefined();
  });
});

describe("what a device uses, gives or reads", () => {
  it("reads the plug by its twin, now and today, with its one power sensor", () => {
    const reading = read("washer", TODAY)!;

    expect(reading.now).toMatchObject({ role: "counted", value: 640 });
    expect(reading.today).toMatchObject({ role: "counted", value: 1.9 });
    expect(reading.until).toBe("2026-12-05T12:15:00Z");
    expect(reading.powerSensor).toBe("sensor.washer_power");
  });

  it("adds up two meters with power, and has no hours for them", () => {
    const reading = read("strip")!;

    expect(reading.now.value).toBe(50);
    expect(reading.countedAs).toBeNull();
    expect(reading.powerSensor).toBeNull();
  });

  it("has no hours for a source's sensor set up as a device too", () => {
    const energy: XrayEnergy = {
      ...ENERGY,
      meters: [
        ...ENERGY.meters,
        meter("sensor.solar_energy", "inverter", {
          power: "sensor.solar_power",
        }),
      ],
    };

    expect(
      readFocusEnergy("inverter", overview, energy, STATES)?.powerSensor,
    ).toBeNull();
  });

  it("says a device measuring energy only has no power right now", () => {
    const reading = read("boiler", TODAY)!;

    expect(reading.now).toMatchObject({ energyOnly: true, value: null });
    expect(reading.today?.value).toBe(3.2);
    expect(reading.powerSensor).toBeNull();
  });

  it("shows what a sensor no settings count reads, never what it uses", () => {
    const reading = read("stove")!;

    expect(reading.role).toBe("not_counted");
    expect(reading.now).toMatchObject({ role: "not_counted", value: 2400 });
    expect(reading.powerSensor).toBeNull();
  });

  it("reads a source that gives, and one that takes", () => {
    expect(read("inverter")!.now).toMatchObject({
      role: "source",
      value: 1500,
    });
    expect(read("battery")!.now).toMatchObject({
      role: "source",
      value: -700,
    });
  });

  it("has no today before its first answer, or without statistics", () => {
    expect(read("washer")!.today).toBeUndefined();

    const reading = read("washer", { ...TODAY, statistics: false })!;
    expect(reading.today).toBeUndefined();
    expect(reading.until).toBeNull();
  });
});

describe("whether a device measures power, without the energy read", () => {
  const hass = {
    entities: {
      "sensor.plug_power": {
        entity_id: "sensor.plug_power",
        device_id: "washer_tasmota",
      },
      "binary_sensor.door": {
        entity_id: "binary_sensor.door",
        device_id: "lamp",
      },
    },
    states: {
      "sensor.plug_power": power("sensor.plug_power", "640"),
      "binary_sensor.door": {
        ...power("binary_sensor.door", "off"),
        attributes: { device_class: "door" },
      },
    },
  };

  it("finds a power sensor on it, or on its twin", () => {
    expect(measuresPower("washer_tasmota", overview, hass)).toBe(true);
    expect(measuresPower("washer", overview, hass)).toBe(true);
  });

  it("finds none on a door sensor, or a device without entities", () => {
    expect(measuresPower("lamp", overview, hass)).toBe(false);
    expect(measuresPower("boiler", overview, hass)).toBe(false);
  });

  it("takes only sensors: a binary sensor of power says there is power, not how much", () => {
    const withBinary = {
      entities: {
        "binary_sensor.power": {
          entity_id: "binary_sensor.power",
          device_id: "lamp",
        },
      },
      states: {
        "binary_sensor.power": {
          ...power("binary_sensor.power", "on"),
          attributes: { device_class: "power" },
        },
      },
    };
    expect(measuresPower("lamp", overview, withBinary)).toBe(false);
  });
});

describe("whether its block has a Today", () => {
  it("has one for a meter on it, and for an energy sensor nothing counts", () => {
    expect(hasToday("washer", overview, ENERGY)).toBe(true);
    const energy: XrayEnergy = {
      ...ENERGY,
      sensors: [
        ...ENERGY.sensors,
        sensor("sensor.stove_energy", "stove", {
          kind: "energy",
          counted: false,
        }),
      ],
    };
    expect(hasToday("stove", overview, energy)).toBe(true);
  });

  it("has none for a source, a device measuring power only, or a plug that only gives a helper its power", () => {
    expect(hasToday("inverter", overview, ENERGY)).toBe(false);
    expect(hasToday("stove", overview, ENERGY)).toBe(false);

    // A helper in no device counts the energy; the plug gives it its power.
    const energy: XrayEnergy = {
      ...ENERGY,
      meters: [
        ...ENERGY.meters,
        meter("sensor.helper_energy", "plug", {
          device: null,
          power: "sensor.plug_power",
        }),
      ],
      sensors: [...ENERGY.sensors, sensor("sensor.plug_power", "plug")],
    };
    expect(focusCounting("plug", overview, energy)?.role).toBe("counted");
    expect(hasToday("plug", overview, energy)).toBe(false);
  });
});

describe("whether its block has Always on", () => {
  it("has it for a counted meter on it, from its twin too", () => {
    expect(hasAlwaysOn("washer", overview, ENERGY)).toBe(true);
    expect(hasAlwaysOn("boiler", overview, ENERGY)).toBe(true);
  });

  it("has none for a source, nor for what no energy settings count", () => {
    expect(hasAlwaysOn("inverter", overview, ENERGY)).toBe(false);
    expect(hasAlwaysOn("stove", overview, ENERGY)).toBe(false);
    expect(hasAlwaysOn("lamp", overview, ENERGY)).toBe(false);

    // An energy sensor nothing counts has a Today, never an Always on.
    const energy: XrayEnergy = {
      ...ENERGY,
      sensors: [
        ...ENERGY.sensors,
        sensor("sensor.stove_energy", "stove", {
          kind: "energy",
          counted: false,
        }),
      ],
    };
    expect(hasToday("stove", overview, energy)).toBe(true);
    expect(hasAlwaysOn("stove", overview, energy)).toBe(false);
  });

  it("has none for the grid import also set up as a device", () => {
    const energy: XrayEnergy = {
      ...ENERGY,
      sources: [
        ...ENERGY.sources,
        {
          type: "grid",
          name: null,
          power: null,
          power_flows: {},
          energy: { from_grid: "sensor.grid_import" },
          device: "lamp",
          area: "attic",
        },
      ],
      meters: [...ENERGY.meters, meter("sensor.grid_import", "lamp")],
    };
    expect(hasAlwaysOn("lamp", overview, energy)).toBe(false);
  });
});

describe("its hours of today", () => {
  const hour = (iso: string, mean: number | null, max: number | null) => ({
    start: Date.parse(iso),
    mean,
    max,
  });

  it("leaves yesterday out, and finds the highest and the busiest hour", () => {
    const hours = readHours(
      [
        hour("2026-12-04T22:00:00Z", 999, 5000),
        hour("2026-12-05T09:00:00Z", 120, 300),
        hour("2026-12-05T10:00:00Z", 880, 2140),
        hour("2026-12-05T11:00:00Z", 400, null),
      ],
      new Date("2026-12-05T12:20:00Z"),
      "UTC",
    )!;

    expect(hours.bars).toHaveLength(24);
    expect(hours.bars[10]).toEqual({
      hour: 10,
      mean: 880,
      start: Date.parse("2026-12-05T10:00:00Z"),
    });
    expect(hours.bars[22]).toEqual({ hour: 22, mean: null, start: null });
    expect(hours.highest).toBe(2140);
    expect(hours.busiest).toBe(10);
  });

  it("counts the hours in the home's time zone", () => {
    const hours = readHours(
      [hour("2026-12-04T23:00:00Z", 50, 60)],
      new Date("2026-12-05T08:00:00Z"),
      "Europe/Amsterdam",
    )!;

    expect(hours.bars[0]).toMatchObject({ hour: 0, mean: 50 });
  });

  it("averages the two hours that share one when the clock goes back", () => {
    // In Amsterdam, 00:00 and 01:00 UTC on 25 October 2026 are both 02:00.
    const hours = readHours(
      [
        hour("2026-10-25T00:00:00Z", 1000, 1200),
        hour("2026-10-25T01:00:00Z", 100, 150),
      ],
      new Date("2026-10-25T12:00:00Z"),
      "Europe/Amsterdam",
    )!;

    expect(hours.bars[2]).toMatchObject({
      hour: 2,
      mean: 550,
      start: Date.parse("2026-10-25T00:00:00Z"),
    });
    expect(hours.highest).toBe(1200);
  });

  it("keeps when an hour starts, half past in India", () => {
    const hours = readHours(
      [hour("2026-12-04T19:00:00Z", 75, 90)],
      new Date("2026-12-05T08:00:00Z"),
      "Asia/Kolkata",
    )!;

    expect(hours.bars[0]).toEqual({
      hour: 0,
      mean: 75,
      start: Date.parse("2026-12-04T19:00:00Z"),
    });
  });

  it("takes a missing type for no number, never for one", () => {
    const hours = readHours(
      [
        { start: Date.parse("2026-12-05T09:00:00Z"), max: 300 },
        { start: Date.parse("2026-12-05T10:00:00Z"), mean: 120 },
      ] as unknown as PowerHour[],
      new Date("2026-12-05T12:20:00Z"),
      "UTC",
    )!;

    expect(hours.bars[9]!.mean).toBeNull();
    expect(hours.bars[10]!.mean).toBe(120);
    expect(hours.highest).toBe(300);
  });

  it("has nothing without a number", () => {
    const at = new Date("2026-12-05T12:20:00Z");
    expect(readHours(undefined, at, "UTC")).toBeUndefined();
    expect(readHours([], at, "UTC")).toBeUndefined();
    expect(
      readHours([hour("2026-12-05T09:00:00Z", null, null)], at, "UTC"),
    ).toBeUndefined();
  });
});
