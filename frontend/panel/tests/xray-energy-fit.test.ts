/**
 * The height of a tile of the Energy lens: as tall as it takes to cut
 * neither the name of a room nor a sentence.
 */
import { describe, expect, it } from "vitest";
import type { DrawnArea } from "../src/xray";
import { alwaysOnTileHeight, energyTileHeight } from "../src/xray-energy-fit";
import type { EnergyRoom } from "../src/xray-energy-home";

const area = (name: string): DrawnArea =>
  ({ id: "room", name, icon: null, devices: [] }) as unknown as DrawnArea;

const room = (overrides: Partial<EnergyRoom> = {}): EnergyRoom => ({
  area: null,
  counted: true,
  value: 38,
  atLeast: false,
  partsOver: false,
  share: 0.02,
  measuring: new Set(),
  missingDevices: new Set(),
  devices: 4,
  missing: 0,
  notCounted: 0,
  nothing: false,
  notOnDashboard: false,
  ...overrides,
});

const options = {
  when: "now" as const,
  setUp: true,
  language: "en",
  t: (key: string) => key.slice(key.lastIndexOf(".") + 1),
};

describe("energyTileHeight", () => {
  it("gives the number a line of its own when it does not fit beside the name", () => {
    const wide = energyTileHeight(area("Lotte's room"), 400, room(), options);
    const narrow = energyTileHeight(area("Lotte's room"), 170, room(), options);

    expect(narrow).toBe(wide + 20);
  });

  it("gives a sentence a second line when it does not fit on one", () => {
    const short = energyTileHeight(area("Toilet"), 400, room(), {
      ...options,
      t: () => "Short",
    });
    const long = energyTileHeight(area("Toilet"), 400, room(), {
      ...options,
      t: () => "A sentence far too long to fit on one line of a tile this wide",
    });

    expect(long).toBeGreaterThan(short);
  });

  it("keeps 12 px between the name and its number, the unit as drawn", () => {
    // Kitchen, with 999.9 kWh beside it: about 166 px of 164 inside a tile
    // 190 wide, which used to fit with 4 px between them, unit too narrow.
    const today = { ...options, when: "today" as const };
    const roomy = energyTileHeight(area("Kitchen"), 400, room(), today);
    const tight = energyTileHeight(area("Kitchen"), 190, room(), today);
    const enough = energyTileHeight(area("Kitchen"), 194, room(), today);

    expect(tight).toBe(roomy + 20);
    expect(enough).toBe(roomy);
  });

  it("keeps the height when a number is read again", () => {
    // In a language where the share line only just fits: off right now,
    // 5%, 31% and 100% each say it in a different length.
    const t = (key: string, values?: Record<string, unknown>) =>
      key.endsWith("share_now")
        ? `${String(values?.share)}% of everything the home uses right now`
        : key.slice(key.lastIndexOf(".") + 1);
    const readings = [
      room({ value: 0, share: 0 }),
      room({ value: 38, share: 0.05 }),
      room({ value: 1040, share: 0.31 }),
      room({ value: 3380, share: 1 }),
      room({ value: null, share: null }),
    ];
    for (const width of [250, 300]) {
      const heights = readings.map((reading) =>
        energyTileHeight(area("Kitchen"), width, reading, { ...options, t }),
      );

      expect(new Set(heights).size).toBe(1);
    }
  });

  it("keeps no room for a bar or a line a room does not draw", () => {
    const counted = energyTileHeight(area("Bedroom"), 300, room(), options);
    // Not counted, a line of how many sensors nothing adds up: no bar.
    const sensors = energyTileHeight(
      area("Bedroom"),
      300,
      room({ counted: false, notCounted: 2 }),
      options,
    );
    // Not counted, nothing measures: under the name, only the foot.
    const nothing = energyTileHeight(
      area("Bedroom"),
      300,
      room({ counted: false, nothing: true }),
      options,
    );

    expect(counted - sensors).toBe(15 + 6 - 10);
    expect(counted - nothing).toBe(10 + 5 + 6 + 15);
  });

  it("keeps no room for a bar or a line in Always on either", () => {
    const texts = {
      amount: true,
      line: "0.5 kWh a day",
      foot: "Measured: 2 of 4",
      devices: 4,
      language: "en",
    };
    const withBar = alwaysOnTileHeight(area("Bedroom"), 300, texts);
    const lineOnly = alwaysOnTileHeight(area("Bedroom"), 300, {
      ...texts,
      amount: false,
    });
    const neither = alwaysOnTileHeight(area("Bedroom"), 300, {
      ...texts,
      amount: false,
      line: undefined,
    });

    expect(withBar - lineOnly).toBe(10 + 5 + 6 - 10);
    expect(lineOnly - neither).toBe(10 + 15);
  });
});
