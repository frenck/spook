import { describe, expect, it } from "vitest";
import type { HomeAssistant } from "@spook/shared/hass";
import {
  BatteryReader,
  DEFAULT_THRESHOLD,
  SILENT_AFTER,
  batteryIcon,
  batteryRows,
  type BatteryOptions,
} from "../src/elements/batteries/batteries";
import {
  batteriesHass,
  batteriesIn,
  charging,
  entity,
  level,
  lowSensor,
  withStates,
  type Home,
} from "./batteries-hass";

const NOW = Date.parse("2026-11-29T12:00:00+00:00");

const NONE: ReadonlySet<string> = new Set();

const options = (overrides: Partial<BatteryOptions> = {}): BatteryOptions => ({
  counted: NONE,
  threshold: DEFAULT_THRESHOLD,
  now: NOW,
  ...overrides,
});

// Every battery in the home counts, like Spook with nothing skipped, unless
// the test says which do.
const rows = (home: Home, overrides: Partial<BatteryOptions> = {}) =>
  batteryRows(
    batteriesHass(home).hass,
    options({ counted: new Set(batteriesIn(home.states ?? [])), ...overrides }),
  );

const keys = (home: Home, overrides: Partial<BatteryOptions> = {}) =>
  rows(home, overrides).map((row) => row.key);

describe("which batteries need attention", () => {
  it("is at or under 20 percent by default, like Home Assistant's view", () => {
    expect(
      keys({
        states: [
          level("sensor.door", "20"),
          level("sensor.window", "21"),
          level("sensor.remote", "3"),
        ],
      }),
    ).toEqual(["sensor.remote", "sensor.door"]);
  });

  it("follows the threshold it is given", () => {
    expect(
      keys(
        { states: [level("sensor.door", "20"), level("sensor.window", "35")] },
        {
          threshold: 40,
        },
      ),
    ).toEqual(["sensor.door", "sensor.window"]);
  });

  it("counts a low battery binary sensor that is on", () => {
    expect(
      rows({
        states: [
          lowSensor("binary_sensor.lock", "on"),
          lowSensor("binary_sensor.tag", "off"),
        ],
      }),
    ).toEqual([
      {
        key: "binary_sensor.lock",
        entityId: "binary_sensor.lock",
        name: "binary_sensor.lock",
        area: undefined,
      },
    ]);
  });

  it("skips a state that is not a number, and one that is unknown", () => {
    expect(
      keys({
        states: [
          level("sensor.weird", "low"),
          level("sensor.sleepy", "unknown"),
          level("sensor.empty", ""),
        ],
      }),
    ).toEqual([]);
  });

  it("leaves out a battery Spook does not count, like one that is skipped", () => {
    expect(
      keys(
        { states: [level("sensor.door", "5"), level("sensor.shed", "5")] },
        { counted: new Set(["sensor.door"]) },
      ),
    ).toEqual(["sensor.door"]);
  });
});

describe("home batteries", () => {
  it("leaves out a home battery of the energy dashboard, by its device", () => {
    expect(
      keys(
        {
          states: [
            level("sensor.home_battery", "5"),
            level("sensor.door", "5"),
          ],
          entities: [
            { entity_id: "sensor.home_battery", device_id: "inverter" },
            { entity_id: "sensor.door", device_id: "door" },
          ],
          devices: [{ id: "inverter" }, { id: "door" }],
        },
        { homeBatteries: new Set(["inverter", "sensor.inverter_energy"]) },
      ),
    ).toEqual(["door"]);
  });

  it("still shows one that went silent: that is no low battery", () => {
    const silentSince = new Date(NOW - SILENT_AFTER).toISOString();
    expect(
      rows(
        { states: [level("sensor.home_battery", "unavailable", silentSince)] },
        { homeBatteries: new Set(["sensor.home_battery"]) },
      ).map((row) => row.silentSince),
    ).toEqual([silentSince]);
  });

  it("leaves out one without a device, by its entity", () => {
    expect(
      keys(
        {
          states: [
            level("sensor.home_battery", "5"),
            level("sensor.door", "5"),
          ],
        },
        { homeBatteries: new Set(["sensor.home_battery"]) },
      ),
    ).toEqual(["sensor.door"]);
  });
});

describe("one row per device", () => {
  const device = { id: "lock", name: "Lock", name_by_user: "Front door" };

  it("has one row for a level and a low sensor on one device", () => {
    const found = rows({
      states: [
        level("sensor.lock_battery", "8"),
        lowSensor("binary_sensor.lock_low", "on"),
      ],
      entities: [
        { entity_id: "sensor.lock_battery", device_id: "lock" },
        { entity_id: "binary_sensor.lock_low", device_id: "lock" },
      ],
      devices: [device],
    });

    expect(found).toEqual([
      {
        key: "lock",
        entityId: "sensor.lock_battery",
        name: "Front door",
        area: undefined,
        level: 8,
      },
    ]);
  });

  it("trusts the device that says low over a level above the threshold", () => {
    const found = rows({
      states: [
        level("sensor.lock_battery", "45"),
        lowSensor("binary_sensor.lock_low", "on"),
      ],
      entities: [
        { entity_id: "sensor.lock_battery", device_id: "lock" },
        { entity_id: "binary_sensor.lock_low", device_id: "lock" },
      ],
      devices: [device],
    });

    expect(found).toEqual([
      expect.objectContaining({
        key: "lock",
        entityId: "binary_sensor.lock_low",
      }),
    ]);
  });

  it("names the row after the device, and tells its area", () => {
    const found = rows({
      states: [level("sensor.lock_battery", "8")],
      entities: [{ entity_id: "sensor.lock_battery", device_id: "lock" }],
      devices: [{ id: "lock", name: "Lock", area_id: "hall" }],
      areas: [{ area_id: "hall", name: "Hall" }],
    });

    expect(found[0]).toMatchObject({ name: "Lock", area: "Hall" });
  });
});

describe("what charges", () => {
  const home = (chargingState: string): Home => ({
    states: [
      level("sensor.vacuum_battery", "10"),
      charging("binary_sensor.vacuum_charging", chargingState),
    ],
    entities: [
      { entity_id: "sensor.vacuum_battery", device_id: "vacuum" },
      { entity_id: "binary_sensor.vacuum_charging", device_id: "vacuum" },
    ],
    devices: [{ id: "vacuum", name: "Vacuum" }],
  });

  it("leaves a device alone while it charges, like Home Assistant", () => {
    expect(keys(home("on"))).toEqual([]);
  });

  it("lists it again once it stops charging", () => {
    expect(keys(home("off"))).toEqual(["vacuum"]);
  });

  it("only counts charging on the same device", () => {
    expect(
      keys({
        states: [
          level("sensor.remote", "10"),
          charging("binary_sensor.other", "on"),
        ],
      }),
    ).toEqual(["sensor.remote"]);
  });
});

describe("a battery that went silent", () => {
  const unavailableSince = (since: number, attributes = {}) =>
    entity(
      "sensor.door",
      "unavailable",
      { device_class: "battery", ...attributes },
      new Date(since).toISOString(),
    );

  it("shows after a day of being unavailable", () => {
    const since = NOW - SILENT_AFTER;

    expect(rows({ states: [unavailableSince(since)] })).toEqual([
      expect.objectContaining({
        key: "sensor.door",
        silentSince: new Date(since).toISOString(),
      }),
    ]);
  });

  it("does not show before that: a start or a reload is a moment", () => {
    expect(
      keys({ states: [unavailableSince(NOW - SILENT_AFTER + 1)] }),
    ).toEqual([]);
    expect(keys({ states: [unavailableSince(NOW)] })).toEqual([]);
  });

  it("does not show for a restored one, whose integration is not there", () => {
    expect(
      keys({
        states: [unavailableSince(NOW - 2 * SILENT_AFTER, { restored: true })],
      }),
    ).toEqual([]);
  });

  it("does not show while another battery entity of the device still reports", () => {
    expect(
      keys({
        states: [
          unavailableSince(NOW - 2 * SILENT_AFTER),
          lowSensor("binary_sensor.door_low", "off"),
        ],
        entities: [
          { entity_id: "sensor.door", device_id: "door" },
          { entity_id: "binary_sensor.door_low", device_id: "door" },
        ],
      }),
    ).toEqual([]);
  });

  it("comes after the batteries with a level", () => {
    expect(
      keys({
        states: [
          unavailableSince(NOW - 2 * SILENT_AFTER),
          level("sensor.remote", "15"),
        ],
      }),
    ).toEqual(["sensor.remote", "sensor.door"]);
  });
});

describe("the icon", () => {
  it("follows the level, the way Home Assistant picks it", () => {
    const icon = (value?: number, silentSince?: string) =>
      batteryIcon({
        key: "a",
        entityId: "a",
        name: "a",
        level: value,
        silentSince,
      });

    expect(icon(4)).toBe("mdi:battery-alert-variant-outline");
    expect(icon(14)).toBe("mdi:battery-10");
    expect(icon(16)).toBe("mdi:battery-20");
    expect(icon(100)).toBe("mdi:battery");
    expect(icon(undefined)).toBe("mdi:battery-alert");
    expect(icon(undefined, "2026-11-01T00:00:00Z")).toBe("mdi:battery-unknown");
  });
});

describe("what it costs", () => {
  const remote: ReadonlySet<string> = new Set(["sensor.remote"]);
  const door: ReadonlySet<string> = new Set(["sensor.door"]);

  const home = (): HomeAssistant =>
    batteriesHass({
      states: [level("sensor.remote", "5"), entity("light.kitchen", "on")],
    }).hass;

  it("works the rows out again only when a battery changed", () => {
    const reader = new BatteryReader();
    let hass = home();
    const first = reader.rows(hass, options({ counted: remote }));

    // A lamp: a new `hass`, nothing to do.
    hass = withStates(hass, entity("light.kitchen", "off"));
    expect(reader.rows(hass, options({ counted: remote }))).toBe(first);
    expect(reader.reads).toBe(1);

    // The battery itself.
    hass = withStates(hass, level("sensor.remote", "4"));
    expect(reader.rows(hass, options({ counted: remote }))[0].level).toBe(4);
    expect(reader.reads).toBe(2);
  });

  it("works them out again for a battery that counts, a registry, or another threshold", () => {
    const reader = new BatteryReader();
    let hass = home();
    reader.rows(hass, options({ counted: remote }));

    // A battery Spook does not count: nothing to do.
    hass = withStates(hass, level("sensor.new", "50"));
    reader.rows(hass, options({ counted: remote }));
    expect(reader.reads).toBe(1);

    const both = new Set(["sensor.remote", "sensor.new"]);
    reader.rows(hass, options({ counted: both }));
    expect(reader.reads).toBe(2);

    hass = { ...hass, entities: { ...hass.entities } };
    reader.rows(hass, options({ counted: both }));
    expect(reader.reads).toBe(3);

    reader.rows(hass, options({ counted: both, threshold: 60 }));
    expect(reader.reads).toBe(4);
  });

  it("works them out again when the state of a battery that counts comes", () => {
    // Spook can tell of a new battery before the frontend has its state.
    const reader = new BatteryReader();
    let hass = home();
    const both = new Set(["sensor.remote", "sensor.new"]);
    reader.rows(hass, options({ counted: both }));

    hass = withStates(hass, level("sensor.new", "3"));

    expect(
      reader.rows(hass, options({ counted: both })).map((row) => row.key),
    ).toEqual(["sensor.new", "sensor.remote"]);
    expect(reader.reads).toBe(2);
  });

  it("notices a battery that went away", () => {
    const reader = new BatteryReader();
    const hass = home();
    reader.rows(hass, options({ counted: remote }));

    const states = { ...hass.states };
    delete states["sensor.remote"];
    expect(
      reader.rows({ ...hass, states }, options({ counted: remote })),
    ).toEqual([]);
  });

  it("notices a battery that went away while another entity came", () => {
    const reader = new BatteryReader();
    const hass = home();
    reader.rows(hass, options({ counted: remote }));

    const states: HomeAssistant["states"] = {
      ...hass.states,
      "light.new": entity("light.new", "on"),
    };
    delete states["sensor.remote"];
    expect(
      reader.rows({ ...hass, states }, options({ counted: remote })),
    ).toEqual([]);
  });

  it("wakes every full hour while a battery is silent, so its time ages", () => {
    const reader = new BatteryReader();
    const hass = batteriesHass({
      states: [
        entity(
          "sensor.door",
          "unavailable",
          { device_class: "battery" },
          new Date(NOW - 2 * SILENT_AFTER).toISOString(),
        ),
      ],
    }).hass;
    reader.rows(hass, options({ counted: door }));

    const hour = 60 * 60 * 1000;
    expect(reader.nextWake(NOW + 1)).toBe(NOW + hour);
    expect(reader.nextWake(NOW + hour - 1)).toBe(NOW + hour);
  });

  it("does not wake at all with nothing silent and nothing on its way", () => {
    const reader = new BatteryReader();
    reader.rows(home(), options({ counted: remote }));

    expect(reader.nextWake(NOW)).toBeUndefined();
  });

  it("knows when the next battery goes silent, and reads again then", () => {
    const reader = new BatteryReader();
    const since = NOW - 1000;
    const hass = batteriesHass({
      states: [
        entity(
          "sensor.door",
          "unavailable",
          { device_class: "battery" },
          new Date(since).toISOString(),
        ),
      ],
    }).hass;

    expect(reader.rows(hass, options({ counted: door }))).toEqual([]);
    expect(reader.nextSilence).toBe(since + SILENT_AFTER);

    expect(
      reader.rows(hass, options({ counted: door, now: since + SILENT_AFTER })),
    ).toHaveLength(1);
    expect(reader.reads).toBe(2);
  });
});
