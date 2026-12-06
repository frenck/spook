/**
 * One room read through the Energy lens: how each device counts, a thing
 * seen by two integrations once.
 */
import type { HassEntity } from "@spook/shared/hass";
import type {
  XrayEnergy,
  XrayEnergySource,
} from "@spook/shared/websocket/xray-energy";
import type { XrayEnergyToday } from "@spook/shared/websocket/xray-energy-today";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { readEnergyRoom, type EnergyDevice } from "../src/xray-energy-room";
import {
  deviceLabel,
  roomGhost,
  tileWords,
} from "../src/xray-energy-room-words";
import { areaAnswer, areaDevice } from "./xray-area-fixtures";
import { xrayOverview } from "./home-assistant";

const overviewDevice = (
  id: string,
  twinOf: string | null = null,
): XrayDevice => ({
  id,
  name: id,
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

const power = (entityId: string, state: string): HassEntity => ({
  entity_id: entityId,
  state,
  attributes: { unit_of_measurement: "W", device_class: "power" },
  last_changed: "2026-12-05T13:20:00Z",
  last_updated: "2026-12-05T13:20:00Z",
});

/**
 * The kitchen: a plug seen by Tasmota and by MQTT, its meter on the
 * Tasmota twin; a boiler measuring energy only; a fridge whose energy
 * sensor is on no energy dashboard.
 */
const ENERGY: XrayEnergy = {
  set_up: true,
  sources: [],
  meters: [
    {
      energy: "sensor.plug_energy",
      power: "sensor.plug_power",
      name: null,
      included_in: null,
      energy_only: false,
      minus_now: [],
      device: "plug_tasmota",
      area: "kitchen",
    },
    {
      energy: "sensor.boiler_energy",
      power: null,
      name: null,
      included_in: null,
      energy_only: true,
      minus_now: [],
      device: "boiler",
      area: "kitchen",
    },
  ],
  sensors: [
    {
      entity_id: "sensor.plug_power",
      kind: "power",
      device: "plug_tasmota",
      area: "kitchen",
      counted: true,
      source: false,
      statistics: true,
      estimated: false,
    },
    {
      entity_id: "sensor.fridge_energy",
      kind: "energy",
      device: "fridge",
      area: "kitchen",
      counted: false,
      source: false,
      statistics: true,
      estimated: false,
    },
  ],
  devices: {
    plug_tasmota: { its_power: ["sensor.plug_power"], energy: [] },
  },
};

const overview = xrayOverview({
  floors: [],
  areas: [
    {
      id: "kitchen",
      name: "Kitchen",
      floor: null,
      icon: null,
      devices: ["plug", "plug_tasmota", "boiler", "fridge"],
    },
  ],
  devices: [
    overviewDevice("plug"),
    overviewDevice("plug_tasmota", "plug"),
    overviewDevice("boiler"),
    overviewDevice("fridge"),
  ],
});

const answer = areaAnswer({
  area: { id: "kitchen", name: "Kitchen", floor: null, icon: null },
  devices: [
    areaDevice("plug"),
    areaDevice("plug_tasmota", { twin_of: "plug" }),
    areaDevice("boiler"),
    areaDevice("fridge"),
  ],
});

const states = { "sensor.plug_power": power("sensor.plug_power", "40") };

describe("readEnergyRoom", () => {
  it("draws a thing seen by two integrations once, its meter on the twin", () => {
    const reading = readEnergyRoom(answer, overview, ENERGY, "now", states);

    const plugs = reading.devices.filter((device) =>
      device.tile.id.startsWith("plug"),
    );
    expect(plugs).toHaveLength(1);
    expect(plugs[0]).toMatchObject({ role: "counted", value: 40 });
  });

  it("says a meter of energy only has no power, right now", () => {
    const reading = readEnergyRoom(answer, overview, ENERGY, "now", states);

    expect(
      reading.devices.find((device) => device.tile.id === "boiler"),
    ).toMatchObject({ role: "counted", energyOnly: true, missing: false });
  });

  it("counts an energy sensor on no dashboard as nothing right now, as measured today", () => {
    const now = readEnergyRoom(answer, overview, ENERGY, "now", states);
    const today = readEnergyRoom(answer, overview, ENERGY, "today", states);

    const fridge = (reading: typeof now) =>
      reading.devices.find((device) => device.tile.id === "fridge");
    expect(fridge(now)?.role).toBe("nothing");
    expect(fridge(today)?.role).toBe("not_counted");
  });

  it("names the device that uses the most", () => {
    const reading = readEnergyRoom(answer, overview, ENERGY, "now", states);

    expect(reading.most?.tile.id).toBe("plug");
  });

  it("counts a meter on a twin in another room for the tile here", () => {
    const energy = structuredClone(ENERGY);
    energy.meters[0]!.device = "plug_hall";
    energy.meters[0]!.area = "hallway";
    energy.sensors[0]!.device = "plug_hall";
    energy.devices = {
      plug_hall: { its_power: ["sensor.plug_power"], energy: [] },
    };
    const elsewhere = xrayOverview({
      ...overview,
      devices: [...overview.devices, overviewDevice("plug_hall", "plug")],
    });

    const reading = readEnergyRoom(answer, elsewhere, energy, "now", states);

    expect(
      reading.devices.find((device) => device.tile.id === "plug"),
    ).toMatchObject({ role: "counted", value: 40 });
  });

  it("names only what the energy settings count, however big the rest reads", () => {
    // Like a pellet stove whose power sensor is its heat, in kW.
    const energy = structuredClone(ENERGY);
    energy.sensors.push({
      entity_id: "sensor.stove_heat",
      kind: "power",
      device: "fridge",
      area: "kitchen",
      counted: false,
      source: false,
      statistics: true,
      estimated: false,
    });
    energy.devices.fridge = { its_power: ["sensor.stove_heat"], energy: [] };

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.stove_heat": power("sensor.stove_heat", "2400"),
    });
    const stove = reading.devices.find(
      (device) => device.tile.id === "fridge",
    )!;

    expect(reading.most?.tile.id).toBe("plug");
    expect(stove).toMatchObject({ role: "not_counted", value: 2400 });
    const label = deviceLabel(
      stove,
      "now",
      "en",
      () => "",
      (key) => key,
    );
    expect(label).toContain("xray.energy.room.device.reads");
    expect(label).not.toContain("xray.energy.room.device.value");
  });

  it("shows what a power sensor the settings leave out reads, never what it uses", () => {
    // The boiler is counted for its energy only; its power sensor is not
    // in the settings, and still shows, without ranking.
    const energy = structuredClone(ENERGY);
    energy.sensors.push({
      entity_id: "sensor.boiler_power",
      kind: "power",
      device: "boiler",
      area: "kitchen",
      counted: false,
      source: false,
      statistics: true,
      estimated: false,
    });
    energy.devices.boiler = { its_power: ["sensor.boiler_power"], energy: [] };

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.boiler_power": power("sensor.boiler_power", "900"),
    });
    const boiler = reading.devices.find(
      (device) => device.tile.id === "boiler",
    )!;

    expect(boiler).toMatchObject({
      role: "counted",
      value: 900,
      reads: true,
      energyOnly: false,
    });
    expect(reading.most?.tile.id).toBe("plug");
    const label = deviceLabel(
      boiler,
      "now",
      "en",
      () => "",
      (key) => key,
    );
    expect(label).toContain("xray.energy.room.device.reads");
    expect(label).not.toContain("xray.energy.room.device.value");
  });

  it("says at least on a reading when one of its sensors has no number", () => {
    const energy = structuredClone(ENERGY);
    energy.sensors.push({
      ...energy.sensors[1]!,
      entity_id: "sensor.fridge_power",
      kind: "power",
    });
    energy.sensors.push({
      ...energy.sensors[1]!,
      entity_id: "sensor.fridge_power_2",
      kind: "power",
    });
    energy.devices.fridge = {
      its_power: ["sensor.fridge_power", "sensor.fridge_power_2"],
      energy: [],
    };

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.fridge_power": power("sensor.fridge_power", "100"),
      "sensor.fridge_power_2": power("sensor.fridge_power_2", "unavailable"),
    });

    expect(
      reading.devices.find((device) => device.tile.id === "fridge"),
    ).toMatchObject({ role: "not_counted", value: 100, atLeast: true });
  });

  it("says what uses the most by the name the energy settings give it", () => {
    // A heat pump on a channel of the plug's meter, named in the settings.
    const energy = structuredClone(ENERGY);
    energy.meters[0]!.name = "Heat pump";

    const reading = readEnergyRoom(answer, overview, energy, "now", states);

    expect(reading.most?.usedAs).toBe("Heat pump");
    expect(
      roomGhost(reading, "en", (key, params) =>
        key.endsWith("say_most_now") ? `${params?.device}` : "",
      ),
    ).toContain("Heat pump");
  });

  it("leaves a device whole when a known meter covers the one without a number", () => {
    const energy = structuredClone(ENERGY);
    energy.meters.push({
      energy: "sensor.outlet_energy",
      power: "sensor.outlet_power",
      name: null,
      included_in: "sensor.plug_energy",
      energy_only: false,
      minus_now: [],
      device: "plug_tasmota",
      area: "kitchen",
    });
    energy.meters[0]!.minus_now = ["sensor.outlet_power"];
    energy.sensors.push({
      ...energy.sensors[0]!,
      entity_id: "sensor.outlet_power",
    });
    energy.devices.plug_tasmota!.its_power.push("sensor.outlet_power");

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.outlet_power": power("sensor.outlet_power", "unavailable"),
    });

    expect(
      reading.devices.find((device) => device.tile.id === "plug"),
    ).toMatchObject({ value: 40, atLeast: false, missing: false });
  });

  it("adds up a battery measured per direction, like the whole home", () => {
    const energy = structuredClone(ENERGY);
    energy.sources.push({
      type: "battery",
      name: null,
      power: "sensor.battery_power",
      power_flows: {
        battery_to_home: "sensor.battery_out",
        grid_to_battery: "sensor.battery_in",
      },
      energy: {},
      device: "boiler",
      area: "kitchen",
    } as XrayEnergy["sources"][number]);
    energy.meters = energy.meters.filter((meter) => meter.device !== "boiler");

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.battery_out": power("sensor.battery_out", "300"),
      "sensor.battery_power": power("sensor.battery_power", "unavailable"),
    });

    expect(
      reading.devices.find((device) => device.tile.id === "boiler"),
    ).toMatchObject({ role: "source", value: 300 });
  });
});

describe("PowerCalc's numbers", () => {
  /** The plug's counted power is PowerCalc's: an estimate, never measured. */
  const estimated: XrayEnergy = {
    ...ENERGY,
    sensors: ENERGY.sensors.map((sensor) =>
      sensor.entity_id === "sensor.plug_power"
        ? { ...sensor, estimated: true }
        : sensor,
    ),
  };

  it("says a device's number is an estimate, by the sensor it comes from", () => {
    const reading = readEnergyRoom(answer, overview, estimated, "now", states);
    const plug = reading.devices.find((device) => device.tile.id === "plug")!;

    expect(plug).toMatchObject({ role: "counted", value: 40, estimated: true });
    expect(tileWords(plug, "now", "en", (key) => key).sub).toBe(
      "xray.energy.room.tile.estimated",
    );
    expect(
      deviceLabel(
        plug,
        "now",
        "en",
        (id) => id ?? "",
        (key) => key,
      ),
    ).toContain("xray.energy.room.device.estimated");
    // Measured is what is left: the room counts the plug apart.
    expect(reading.room.measuring).toEqual(new Set(["plug"]));
    expect(reading.room.estimated).toEqual(new Set(["plug"]));
  });

  it("says nothing of an estimate when the number is measured", () => {
    const reading = readEnergyRoom(answer, overview, ENERGY, "now", states);
    const plug = reading.devices.find((device) => device.tile.id === "plug")!;

    expect(plug.estimated).toBe(false);
    expect(tileWords(plug, "now", "en", (key) => key).sub).toBeUndefined();
    expect(reading.room.estimated).toEqual(new Set());
  });
});

describe("whose a meter is", () => {
  it("is the device of its power sensor, right now: an area helper's energy has none", () => {
    const energy = structuredClone(ENERGY);
    energy.meters[0]!.device = null;

    const reading = readEnergyRoom(answer, overview, energy, "now", states);

    expect(
      reading.devices.find((device) => device.tile.id === "plug"),
    ).toMatchObject({ role: "counted", value: 40, missing: false });
  });
});

describe("what nothing adds up, today", () => {
  it("says at least when one of its energy sensors has no statistics", () => {
    const energy = structuredClone(ENERGY);
    energy.sensors.push({
      ...energy.sensors[1]!,
      entity_id: "sensor.fridge_energy_2",
    });
    const today = {
      set_up: true,
      statistics: true,
      since: "2026-12-05T00:00:00+01:00",
      until: "2026-12-05T13:15:00+01:00",
      home: 10,
      home_missing: [],
      placed: 0,
      placed_at_least: false,
      not_placed: 10,
      over: false,
      meters: {},
      areas: [],
      devices: {},
      sensors: { "sensor.fridge_energy": 3, "sensor.fridge_energy_2": null },
    } as unknown as XrayEnergyToday;

    const reading = readEnergyRoom(
      answer,
      overview,
      energy,
      "today",
      states,
      today,
    );

    expect(
      reading.devices.find((device) => device.tile.id === "fridge"),
    ).toMatchObject({ role: "not_counted", value: 3, atLeast: true });
  });
});

describe("sources", () => {
  it("adds up every source on one device, like a hybrid inverter", () => {
    const energy = structuredClone(ENERGY);
    energy.meters = energy.meters.filter((meter) => meter.device !== "boiler");
    for (const [type, power] of [
      ["solar", "sensor.solar_power"],
      ["battery", "sensor.battery_power"],
    ] as const) {
      energy.sources.push({
        type,
        name: null,
        power,
        power_flows: {},
        energy: {},
        device: "boiler",
        area: "kitchen",
      } as XrayEnergy["sources"][number]);
    }

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.solar_power": power("sensor.solar_power", "600"),
      "sensor.battery_power": power("sensor.battery_power", "-200"),
    });

    expect(
      reading.devices.find((device) => device.tile.id === "boiler"),
    ).toMatchObject({ role: "source", value: 400, atLeast: false });
  });

  const twoSources = (
    first: [XrayEnergySource["type"], string],
    second: [XrayEnergySource["type"], string],
  ) => {
    const energy = structuredClone(ENERGY);
    energy.meters = energy.meters.filter((meter) => meter.device !== "boiler");
    for (const [type, power] of [first, second]) {
      energy.sources.push({
        type,
        name: null,
        power,
        power_flows: {},
        energy: {},
        device: "boiler",
        area: "kitchen",
      } as XrayEnergySource);
    }
    return energy;
  };
  const boiler = (reading: ReturnType<typeof readEnergyRoom>) =>
    reading.devices.find((device) => device.tile.id === "boiler");

  it("reads a source also set up as an individual device as the source", () => {
    // The grid import as a device too, on the meter it comes from: like
    // its focus page, not counted without a number.
    const energy = structuredClone(ENERGY);
    energy.meters = energy.meters.filter((meter) => meter.device !== "boiler");
    energy.sources.push({
      type: "grid",
      name: null,
      power: "sensor.grid_power",
      power_flows: {},
      energy: { from_grid: "sensor.grid_import" },
      device: "boiler",
      area: "kitchen",
    });
    energy.meters.push({
      energy: "sensor.grid_import",
      power: null,
      name: null,
      included_in: null,
      energy_only: true,
      minus_now: [],
      device: "boiler",
      area: "kitchen",
    });

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.grid_power": power("sensor.grid_power", "1800"),
    });

    expect(boiler(reading)).toMatchObject({ role: "source", value: 1800 });
  });

  it("reads a device with a source's other sensor as that source", () => {
    // The grid placed on another device by its power; its import sensor
    // sits on the boiler, so the boiler is the grid's too.
    const energy = structuredClone(ENERGY);
    energy.meters = energy.meters.filter((meter) => meter.device !== "boiler");
    energy.sources.push({
      type: "grid",
      name: null,
      power: "sensor.grid_power",
      power_flows: {},
      energy: { from_grid: "sensor.grid_import" },
      device: "p1",
      area: "cupboard",
    });
    energy.sensors.push({
      entity_id: "sensor.grid_import",
      kind: "energy",
      device: "boiler",
      area: "kitchen",
      counted: false,
      source: true,
      statistics: true,
      estimated: false,
    });

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.grid_power": power("sensor.grid_power", "1800"),
    });

    expect(boiler(reading)).toMatchObject({ role: "source", value: 1800 });
  });

  it("says at least when a missing source can only give", () => {
    const energy = twoSources(
      ["battery", "sensor.battery_power"],
      ["solar", "sensor.solar_power"],
    );

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.battery_power": power("sensor.battery_power", "300"),
      "sensor.solar_power": power("sensor.solar_power", "unavailable"),
    });

    expect(boiler(reading)).toMatchObject({ value: 300, atLeast: true });
  });

  it("gives no number when a missing source could take", () => {
    const energy = twoSources(
      ["battery", "sensor.battery_power"],
      ["solar", "sensor.solar_power"],
    );

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.solar_power": power("sensor.solar_power", "600"),
      "sensor.battery_power": power("sensor.battery_power", "unavailable"),
    });

    expect(boiler(reading)).toMatchObject({ value: null, atLeast: false });
  });

  it("reads a home meter as use, not supply", () => {
    const energy = twoSources(
      ["home", "sensor.home_power"],
      ["home", "sensor.home_power_2"],
    );

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.home_power": power("sensor.home_power", "1234"),
      "sensor.home_power_2": power("sensor.home_power_2", "0"),
    });
    const device = boiler(reading)!;

    expect(device).toMatchObject({ role: "source", value: 1234 });
    const label = deviceLabel(
      device,
      "now",
      "en",
      () => "",
      (key) => key,
    );
    expect(label).toContain("xray.energy.room.device.value");
    expect(label).toContain("xray.energy.room.device.source_home");
    expect(label).not.toContain("source_gives");
  });

  it("leaves out a home meter next to what gives", () => {
    const energy = twoSources(
      ["solar", "sensor.solar_power"],
      ["home", "sensor.home_power"],
    );

    const reading = readEnergyRoom(answer, overview, energy, "now", {
      ...states,
      "sensor.solar_power": power("sensor.solar_power", "600"),
      "sensor.home_power": power("sensor.home_power", "1234"),
    });

    expect(boiler(reading)).toMatchObject({ value: 600, atLeast: false });
  });

  it("says what a source gives or takes, never that it uses it", () => {
    const source = (value: number) =>
      ({
        tile: { name: "Battery" },
        role: "source",
        value,
        atLeast: false,
        missing: false,
        energyOnly: false,
        partOf: null,
      }) as unknown as EnergyDevice;
    const say = (value: number) =>
      deviceLabel(
        source(value),
        "now",
        "en",
        () => "",
        (key) => key,
      );

    expect(say(300)).toContain("xray.energy.room.device.source_gives");
    expect(say(-300)).toContain("xray.energy.room.device.source_takes");
    expect(say(-300)).not.toContain("xray.energy.room.device.value");
  });

  it("says at least on what gives, out loud too", () => {
    const device = {
      tile: { name: "Inverter" },
      role: "source",
      value: 600,
      atLeast: true,
      missing: false,
      energyOnly: false,
      partOf: null,
      source: { type: "solar" },
    } as unknown as EnergyDevice;

    expect(
      deviceLabel(
        device,
        "now",
        "en",
        () => "",
        (key) => key,
      ),
    ).toContain("xray.energy.room.device.source_gives_at_least");
  });

  it("keeps the sign of a reading that is no supply", () => {
    const device = {
      role: "not_counted",
      value: -200,
      atLeast: false,
      missing: false,
      energyOnly: false,
      source: null,
    } as unknown as EnergyDevice;

    expect(tileWords(device, "now", "en", (key) => key).value).toBe("-200 W");
  });
});

describe("tileWords", () => {
  it("says at least on a device nothing adds up, too", () => {
    const device = {
      role: "not_counted",
      value: 7,
      atLeast: true,
      missing: false,
      energyOnly: false,
    } as EnergyDevice;

    expect(tileWords(device, "now", "en", (key) => key).value).toBe(
      "xray.energy.room.tile.at_least",
    );
  });
});
