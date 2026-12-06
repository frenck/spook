/**
 * The sums of the Energy lens, from the same table of cases as the
 * backend's tests: `tests/xray_energy_cases.json`, read by
 * `tests/test_xray_energy.py` too. A case is named after its Python test.
 */
import type { HassEntity } from "@spook/shared/hass";
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  devicesNow,
  estimatedDevices,
  homePower,
  place,
  powerNow,
  valueOf,
  wattsOf,
} from "../src/xray-energy";

interface Cases {
  watts: {
    name: string;
    state: string;
    unit: string | null;
    watts: number | null;
  }[];
  place: {
    name: string;
    meters: { energy: string; area: string | null; part_of: string | null }[];
    values: Record<string, number | null>;
    rests: Record<string, number | null>;
    total: { value: number; at_least: boolean };
    rooms: {
      area: string | null;
      value: number | null;
      at_least: boolean;
      parts_over: boolean;
    }[];
    parts_over: string[];
  }[];
  home: {
    name: string;
    sources: {
      type: "grid" | "solar" | "battery" | "home";
      power: string | null;
      power_flows: Record<string, string>;
    }[];
    watts: Record<string, number | null>;
    home: number | null;
    home_missing: string[];
  }[];
  users: {
    name: string;
    set_up: boolean;
    sensors: {
      entity_id: string;
      device: string;
      counted: boolean;
      source: boolean;
    }[];
    meters: {
      energy: string;
      power: string | null;
      device: string;
      name: string | null;
      part_of_now: string | null;
    }[];
    sources: { type: "grid" | "solar" | "battery" | "home"; device: string }[];
    its_power: Record<string, string[]>;
    twin_of: Record<string, string>;
    watts: Record<string, number | null>;
    users: Record<
      string,
      { value: number; at_least: boolean; name: string | null }
    >;
  }[];
}

const CASES = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../../../tests/xray_energy_cases.json"),
    "utf8",
  ),
) as Cases;

const close = (value: number | null) =>
  value === null ? null : expect.closeTo(value, 6);

const sensor = (
  entityId: string,
  state: string,
  unit: string | null = "W",
): HassEntity => ({
  entity_id: entityId,
  state,
  attributes: unit === null ? {} : { unit_of_measurement: unit },
  last_changed: "2026-12-05T13:20:00Z",
  last_updated: "2026-12-05T13:20:00Z",
});

describe("wattsOf", () => {
  it.each(CASES.watts.map((each) => [each.name, each] as const))(
    "%s",
    (_name, each) => {
      expect(wattsOf(sensor("sensor.power", each.state, each.unit))).toEqual(
        close(each.watts),
      );
    },
  );

  it("reads a sensor that is not there as none", () => {
    expect(wattsOf(undefined)).toBeNull();
  });
});

describe("place", () => {
  it.each(CASES.place.map((each) => [each.name, each] as const))(
    "%s",
    (_name, each) => {
      const placed = place(
        each.meters,
        new Map(Object.entries(each.values)),
        new Map(each.meters.map((meter) => [meter.energy, meter.part_of])),
      );

      expect(Object.fromEntries(placed.rests)).toEqual(
        Object.fromEntries(
          Object.entries(each.rests).map(([id, rest]) => [id, close(rest)]),
        ),
      );
      expect(placed.total.value).toBeCloseTo(each.total.value, 6);
      expect(placed.total.atLeast).toBe(each.total.at_least);
      const rooms = [...placed.rooms.entries()]
        .sort(([one], [other]) =>
          one === null ? -1 : other === null ? 1 : one.localeCompare(other),
        )
        .map(([area, added]) => ({
          area,
          value: valueOf(added),
          at_least: added.atLeast,
          parts_over: added.partsOver,
        }));
      expect(rooms).toEqual(
        each.rooms.map((room) => ({ ...room, value: close(room.value) })),
      );
      expect([...placed.partsOver].sort()).toEqual(each.parts_over);
    },
  );
});

describe("homePower", () => {
  it.each(CASES.home.map((each) => [each.name, each] as const))(
    "%s",
    (_name, each) => {
      const { home, missing } = homePower(
        each.sources,
        new Map(Object.entries(each.watts)),
      );

      expect(home).toEqual(close(each.home));
      expect(missing.sort()).toEqual(each.home_missing);
    },
  );
});

describe("powerNow", () => {
  const energy = (overrides: Partial<XrayEnergy> = {}): XrayEnergy => ({
    set_up: true,
    sources: [
      {
        type: "grid",
        name: null,
        power: "sensor.grid_power",
        power_flows: {},
        energy: { from_grid: "sensor.grid_import" },
        device: null,
        area: null,
      },
    ],
    meters: [
      {
        energy: "sensor.group_energy",
        power: "sensor.group_power",
        name: "Kitchen group",
        included_in: null,
        energy_only: false,
        minus_now: ["sensor.dishwasher_power"],
        device: "group",
        area: "cupboard",
      },
      {
        energy: "sensor.dishwasher_energy",
        power: "sensor.dishwasher_power",
        name: null,
        included_in: "sensor.group_energy",
        energy_only: false,
        minus_now: [],
        device: "dishwasher",
        area: "kitchen",
      },
      {
        energy: "sensor.fridge_energy",
        power: null,
        name: null,
        included_in: "sensor.group_energy",
        energy_only: true,
        minus_now: [],
        device: "fridge",
        area: "kitchen",
      },
    ],
    sensors: [],
    devices: {},
    ...overrides,
  });

  it("places a part in its own room, and only the rest at its parent", () => {
    const now = powerNow(energy(), {
      "sensor.grid_power": sensor("sensor.grid_power", "800"),
      "sensor.group_power": sensor("sensor.group_power", "0.5", "kW"),
      "sensor.dishwasher_power": sensor("sensor.dishwasher_power", "300"),
    });

    expect(now.home).toBe(800);
    expect(valueOf(now.placed.rooms.get("cupboard")!)).toBe(200);
    expect(valueOf(now.placed.rooms.get("kitchen")!)).toBe(300);
    expect(now.placedValue).toBe(500);
    expect(now.notPlaced).toBe(300);
    expect(now.over).toBe(false);
  });

  it("says at least for a room with a meter without a number", () => {
    const now = powerNow(energy(), {
      "sensor.grid_power": sensor("sensor.grid_power", "800"),
      "sensor.group_power": sensor("sensor.group_power", "500"),
      "sensor.dishwasher_power": sensor(
        "sensor.dishwasher_power",
        "unavailable",
      ),
    });

    expect(now.placed.rooms.get("kitchen")).toMatchObject({ atLeast: true });
    expect(valueOf(now.placed.rooms.get("kitchen")!)).toBeNull();
  });

  it("adds nothing up without energy settings", () => {
    const now = powerNow(
      energy({ set_up: false, sources: [], meters: [] }),
      {},
    );

    expect(now.home).toBeNull();
    expect(now.placedValue).toBeNull();
    expect(now.notPlaced).toBeNull();
  });

  it("keeps two meters on one power sensor apart, by their statistic", () => {
    const now = powerNow(
      energy({
        meters: [
          {
            energy: "sensor.house_energy",
            power: "sensor.shared_power",
            name: null,
            included_in: null,
            energy_only: false,
            minus_now: ["sensor.shared_power"],
            device: "meter",
            area: "cupboard",
          },
          {
            energy: "sensor.house_energy_tariff",
            power: "sensor.shared_power",
            name: null,
            included_in: "sensor.house_energy",
            energy_only: false,
            minus_now: [],
            device: "meter",
            area: "cupboard",
          },
        ],
      }),
      {
        "sensor.grid_power": sensor("sensor.grid_power", "800"),
        "sensor.shared_power": sensor("sensor.shared_power", "500"),
      },
    );

    expect(now.placedValue).toBe(500);
  });

  it("says when the meters place more than the home uses", () => {
    const now = powerNow(energy(), {
      "sensor.grid_power": sensor("sensor.grid_power", "400"),
      "sensor.group_power": sensor("sensor.group_power", "500"),
      "sensor.dishwasher_power": sensor("sensor.dishwasher_power", "300"),
    });

    expect(now.over).toBe(true);
    expect(now.notPlaced).toBe(0);
  });
});

describe("devicesNow, by the cases", () => {
  it.each(CASES.users.map((each) => [each.name, each] as const))(
    "%s",
    (_name, each) => {
      const energy: XrayEnergy = {
        set_up: each.set_up,
        sources: each.sources.map((source) => ({
          type: source.type,
          name: null,
          power: null,
          power_flows: {},
          energy: {},
          device: source.device,
          area: null,
        })),
        meters: each.meters.map((meter) => ({
          energy: meter.energy,
          power: meter.power,
          name: meter.name,
          included_in: meter.part_of_now,
          energy_only: false,
          minus_now: [],
          device: meter.device,
          area: null,
        })),
        sensors: each.sensors.map((sensor) => ({
          entity_id: sensor.entity_id,
          kind: "power" as const,
          device: sensor.device,
          area: null,
          counted: sensor.counted,
          source: sensor.source,
          statistics: true,
          estimated: false,
        })),
        devices: Object.fromEntries(
          Object.entries(each.its_power).map(([device, its]) => [
            device,
            { its_power: its, energy: [] },
          ]),
        ),
      };
      const watts = new Map(Object.entries(each.watts));
      const standFor = (device: string) => each.twin_of[device] ?? device;

      const users = devicesNow(energy, watts, standFor);

      expect(
        Object.fromEntries(
          [...users].map(([device, used]) => [
            device,
            { value: used.value, at_least: used.atLeast, name: used.name },
          ]),
        ),
      ).toEqual(each.users);
    },
  );
});

describe("devicesNow", () => {
  // A power strip that measures in all, and one of its outlets on its own:
  // both on the strip's device, the outlet's meter counted inside the strip.
  const strip = (setUp = true): XrayEnergy => ({
    set_up: setUp,
    sources: [],
    meters: setUp
      ? [
          {
            energy: "sensor.strip_energy",
            power: "sensor.strip_power",
            name: null,
            included_in: null,
            energy_only: false,
            minus_now: ["sensor.outlet_power"],
            device: "strip",
            area: "office",
          },
          {
            energy: "sensor.outlet_energy",
            power: "sensor.outlet_power",
            name: null,
            included_in: "sensor.strip_energy",
            energy_only: false,
            minus_now: [],
            device: "strip",
            area: "office",
          },
        ]
      : [],
    sensors: ["sensor.strip_power", "sensor.outlet_power"].map((entityId) => ({
      entity_id: entityId,
      kind: "power" as const,
      device: "strip",
      area: "office",
      counted: setUp,
      source: false,
      statistics: true,
      estimated: false,
    })),
    devices: {
      strip: {
        its_power: ["sensor.strip_power", "sensor.outlet_power"],
        energy: [],
      },
    },
  });

  it("counts a strip once, not the strip and its outlet", () => {
    const watts = new Map([
      ["sensor.strip_power", 500],
      ["sensor.outlet_power", 300],
    ]);

    expect(devicesNow(strip(), watts).get("strip")).toEqual({
      value: 500,
      atLeast: false,
      name: null,
    });
  });

  it("counts the outlet when the strip has no number", () => {
    const watts = new Map<string, number | null>([
      ["sensor.strip_power", null],
      ["sensor.outlet_power", 300],
    ]);

    expect(devicesNow(strip(), watts).get("strip")).toEqual({
      value: 300,
      atLeast: true,
      name: null,
    });
  });

  it("leaves out what the energy settings do not count: it is no user", () => {
    const energy = strip();
    energy.meters = [];
    energy.sensors = energy.sensors.map((each) => ({
      ...each,
      counted: false,
    }));
    const watts = new Map([
      ["sensor.strip_power", 100],
      ["sensor.outlet_power", 60],
    ]);

    expect(devicesNow(energy, watts).has("strip")).toBe(false);
  });

  it("counts a strip once when its outlet is on a twin", () => {
    const energy = strip();
    energy.sensors = energy.sensors.map((each) =>
      each.entity_id === "sensor.outlet_power"
        ? { ...each, device: "strip_twin" }
        : each,
    );
    energy.devices = {
      strip: { its_power: ["sensor.strip_power"], energy: [] },
      strip_twin: { its_power: ["sensor.outlet_power"], energy: [] },
    };
    const watts = new Map([
      ["sensor.strip_power", 500],
      ["sensor.outlet_power", 300],
    ]);
    const standFor = (device: string) =>
      device === "strip_twin" ? "strip" : device;

    expect(Object.fromEntries(devicesNow(energy, watts, standFor))).toEqual({
      strip: { value: 500, atLeast: false, name: null },
    });
  });

  it.each([
    ["the meter first", false],
    ["its tariff meter first", true],
  ])(
    "keeps a device whose meter and tariff meter share a sensor: %s",
    (_name, reversed) => {
      const energy = strip();
      const [total, tariff] = energy.meters;
      energy.meters = [
        { ...total!, minus_now: [] },
        {
          ...tariff!,
          power: "sensor.strip_power",
          included_in: "sensor.strip_energy",
        },
      ];
      if (reversed) {
        energy.meters.reverse();
      }
      energy.devices = {
        strip: { its_power: ["sensor.strip_power"], energy: [] },
      };
      const watts = new Map([["sensor.strip_power", 500]]);

      expect(devicesNow(energy, watts).get("strip")).toEqual({
        value: 500,
        atLeast: false,
        name: null,
      });
    },
  );

  it("adds up the counted sensors of twins, and leaves the rest out", () => {
    const energy = strip();
    energy.meters = [];
    energy.sensors = [
      ...energy.sensors,
      {
        entity_id: "sensor.twin_power",
        kind: "power",
        device: "strip_twin",
        area: "office",
        counted: false,
        source: false,
        statistics: true,
        estimated: false,
      },
    ];
    energy.devices = {
      strip: {
        its_power: ["sensor.strip_power", "sensor.outlet_power"],
        energy: [],
      },
      strip_twin: { its_power: ["sensor.twin_power"], energy: [] },
    };
    const watts = new Map([
      ["sensor.strip_power", 100],
      ["sensor.outlet_power", 60],
      ["sensor.twin_power", 100],
    ]);
    const standFor = (device: string) =>
      device === "strip_twin" ? "strip" : device;

    expect(devicesNow(energy, watts, standFor).get("strip")).toEqual({
      value: 160,
      atLeast: false,
      name: null,
    });
  });

  it("has no user without energy settings: nothing says what is used", () => {
    const watts = new Map([
      ["sensor.strip_power", 100],
      ["sensor.outlet_power", 60],
    ]);

    expect(devicesNow(strip(false), watts).size).toBe(0);
  });
});

describe("estimatedDevices", () => {
  /** A plug with a real meter, and PowerCalc's power and energy beside it. */
  const plug = (counted: "real" | "powercalc" | "none"): XrayEnergy => ({
    set_up: counted !== "none",
    sources: [],
    meters: [],
    sensors: (["real", "powercalc"] as const).flatMap((maker) =>
      (["power", "energy"] as const).map((kind) => ({
        entity_id: `sensor.${maker}_${kind}`,
        kind,
        device: "plug",
        area: "office",
        counted: counted === maker,
        source: false,
        statistics: true,
        estimated: maker === "powercalc",
      })),
    ),
    devices: {},
  });

  it("goes by what the energy settings count, not by the device", () => {
    expect(estimatedDevices(plug("real"), "power")).toEqual(new Set());
    expect(estimatedDevices(plug("powercalc"), "power")).toEqual(
      new Set(["plug"]),
    );
    expect(estimatedDevices(plug("powercalc"), "energy")).toEqual(
      new Set(["plug"]),
    );
  });

  it("calls a device with a real meter beside measured, when nothing counts", () => {
    expect(estimatedDevices(plug("none"), "power")).toEqual(new Set());
  });

  it("goes by the other kind for a device without the one asked", () => {
    const energy = plug("none");
    energy.sensors = energy.sensors.filter(
      (sensor) => sensor.entity_id !== "sensor.real_energy",
    );

    // Today its energy is only PowerCalc's: estimated. Now the plug measures.
    expect(estimatedDevices(energy, "energy")).toEqual(new Set(["plug"]));
    expect(estimatedDevices(energy, "power")).toEqual(new Set());
  });
});
