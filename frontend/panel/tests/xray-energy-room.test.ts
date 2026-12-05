/**
 * One room read through the Energy lens: how each device counts, a thing
 * seen by two integrations once.
 */
import type { HassEntity } from "@spook/shared/hass";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayDevice } from "@spook/shared/websocket/xray-overview";
import { describe, expect, it } from "vitest";
import { readEnergyRoom } from "../src/xray-energy-room";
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
    },
    {
      entity_id: "sensor.fridge_energy",
      kind: "energy",
      device: "fridge",
      area: "kitchen",
      counted: false,
      source: false,
      statistics: true,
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
});
