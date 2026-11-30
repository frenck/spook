import { describe, expect, it } from "vitest";
import {
  DEFAULT_UNAVAILABLE_FOR,
  checkUnavailableFor,
  domainsOf,
  nextWake,
  toMilliseconds,
  unavailableRows,
} from "../src/elements/unavailable-devices/devices";
import {
  NOW,
  event,
  gone,
  hoursAgo,
  member,
  unavailableHass,
} from "./unavailable-hass";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("how long a device is gone before it is a row", () => {
  it("reads a duration the way Home Assistant takes one", () => {
    expect(toMilliseconds({ hours: 24 })).toBe(DAY);
    expect(toMilliseconds({ days: 1, minutes: 30 })).toBe(DAY + 30 * 60_000);
    expect(toMilliseconds("01:30:00")).toBe(90 * 60_000);
    expect(toMilliseconds("2:05")).toBe(125 * 60_000);
    expect(toMilliseconds("an hour")).toBeUndefined();
    expect(toMilliseconds({ weeks: 1 })).toBeUndefined();
    expect(toMilliseconds({ hours: -1 })).toBeUndefined();
    expect(toMilliseconds(24)).toBeUndefined();
    expect(toMilliseconds({ hours: Number.NaN })).toBeUndefined();
    expect(toMilliseconds({ hours: Infinity })).toBeUndefined();
    // Every part a number, the whole too big for one.
    expect(toMilliseconds({ days: 1e308 })).toBeUndefined();
  });

  it("is a day by default, like the silence of the batteries card", () => {
    expect(DEFAULT_UNAVAILABLE_FOR).toBe(DAY);
  });

  it("refuses less than a minute: a reload makes devices gone for a moment", () => {
    expect(() => checkUnavailableFor({ seconds: 30 })).toThrow();
    expect(() => checkUnavailableFor("00:00:00")).toThrow();
    expect(() => checkUnavailableFor("soon")).toThrow();
    expect(() => checkUnavailableFor({ minutes: 1 })).not.toThrow();
    expect(() => checkUnavailableFor(undefined)).not.toThrow();
  });
});

describe("the rows", () => {
  const devices = [
    { id: "lamp", name: "Lamp", area_id: "office" },
    { id: "tree", name: "Tree", name_by_user: "Christmas tree" },
    { id: "bridge", name: "Garden bridge", area_id: "garden" },
    { id: "kitchen_lamp", name: "Kitchen lamp", area_id: "kitchen" },
  ];
  const areas = [
    { area_id: "office", name: "Office" },
    { area_id: "garden", name: "Garden" },
    { area_id: "kitchen", name: "Kitchen" },
  ];

  it("leaves out what is not gone long enough yet, longest gone first", () => {
    const { hass } = unavailableHass({ devices, areas });
    const rows = unavailableRows(
      hass,
      event({
        devices: [gone("tree", 30), gone("lamp", 72), gone("bridge", 2)],
      }),
      DAY,
      NOW,
    );

    expect(rows.map((row) => row.name)).toEqual(["Lamp", "Christmas tree"]);
    expect(rows[0]).toMatchObject({
      kind: "device",
      area: "Office",
      integration: "MQTT",
      since: hoursAgo(72),
      path: "/config/devices/device/lamp",
    });
  });

  it("says the area only when the name does not already", () => {
    const { hass } = unavailableHass({ devices, areas });
    const [row] = unavailableRows(
      hass,
      event({ devices: [gone("kitchen_lamp", 30)] }),
      DAY,
      NOW,
    );

    expect(row.area).toBeUndefined();
  });

  it("counts what is behind a hub, and a whole integration as one row", () => {
    const { hass } = unavailableHass({ devices, areas });
    const rows = unavailableRows(
      hass,
      event({
        devices: [
          gone("bridge", 48, {
            behind: [member("one", 50), member("two", 50)],
          }),
        ],
        integrations: [
          {
            config_entry_id: "entry",
            domain: "mqtt",
            since: hoursAgo(25),
            devices: [member("a", 30), member("b", 30), member("c", 30)],
          },
        ],
      }),
      DAY,
      NOW,
    );

    expect(rows.map((row) => [row.kind, row.name, row.count])).toEqual([
      ["device", "Garden bridge", 2],
      ["integration", "MQTT", 3],
    ]);
    expect(rows[1].path).toBe("/config/integrations/integration/mqtt");
  });

  it("names a device that is not in the registry of the frontend by its ID", () => {
    const { hass } = unavailableHass();
    const [row] = unavailableRows(
      hass,
      event({ devices: [gone("ghost", 30)] }),
      DAY,
      NOW,
    );

    expect(row.name).toBe("ghost");
  });
});

describe("a group that is not gone long enough yet", () => {
  it("shows the devices behind a hub that are gone long enough on their own", () => {
    const { hass } = unavailableHass();
    const rows = unavailableRows(
      hass,
      event({
        devices: [
          gone("bridge", 1, {
            behind: [member("old", 48), member("new", 1)],
          }),
        ],
      }),
      DAY,
      NOW,
    );

    expect(rows.map((row) => [row.key, row.count])).toEqual([["old", 0]]);
  });

  it("shows the devices of an integration that were gone before it all went", () => {
    const { hass } = unavailableHass();
    const rows = unavailableRows(
      hass,
      event({
        integrations: [
          {
            config_entry_id: "entry",
            domain: "mqtt",
            since: hoursAgo(1),
            devices: [member("lamp", 48), member("plug", 1)],
          },
        ],
      }),
      DAY,
      NOW,
    );

    expect(rows.map((row) => [row.kind, row.key, row.since])).toEqual([
      ["device", "lamp", hoursAgo(48)],
    ]);
  });
});

describe("a device behind a hub of another integration", () => {
  it("names its own integration on a row of its own", () => {
    const { hass } = unavailableHass();
    const [row] = unavailableRows(
      hass,
      event({
        devices: [
          gone("bridge", 1, { domain: "hue", behind: [member("plug", 48)] }),
        ],
      }),
      DAY,
      NOW,
    );

    expect(row).toMatchObject({ key: "plug", integration: "MQTT" });
  });

  it("loads the title of its integration too", () => {
    expect(
      domainsOf(
        event({
          devices: [
            gone("bridge", 1, {
              domain: "hue",
              behind: [member("plug", 48, "zha")],
            }),
          ],
        }),
      ),
    ).toEqual(["hue", "zha"]);
  });
});

describe("waking by itself", () => {
  it("wakes when the next device has been gone long enough", () => {
    const data = event({ devices: [gone("lamp", 20)] });

    expect(nextWake(data, DAY, NOW)).toBe(NOW + 4 * HOUR);
  });

  it("wakes every full hour while there are rows, so 'gone' ages", () => {
    const data = event({ devices: [gone("lamp", 30)] });

    expect(nextWake(data, DAY, NOW)).toBe(NOW + HOUR);
  });

  it("wakes when a member of a group has been gone long enough", () => {
    const data = event({
      devices: [gone("bridge", 1, { behind: [member("sensor", 20)] })],
    });

    expect(nextWake(data, DAY, NOW)).toBe(NOW + 4 * HOUR);
  });

  it("wakes every minute while a row is gone less than an hour", () => {
    const data = event({ devices: [gone("lamp", 0.5)] });

    expect(nextWake(data, 60_000, NOW)).toBe(NOW + 60_000);
  });

  it("never waits longer than a browser timer can", () => {
    const data = event({ devices: [gone("lamp", 1)] });

    expect(nextWake(data, 60 * DAY, NOW)).toBe(NOW + 2_147_483_647);
  });

  it("sleeps with nothing gone", () => {
    expect(nextWake(event(), DAY, NOW)).toBeUndefined();
    expect(nextWake(undefined, DAY, NOW)).toBeUndefined();
  });
});
