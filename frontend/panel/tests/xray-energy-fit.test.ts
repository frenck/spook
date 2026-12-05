/**
 * The height of a tile of the Energy lens: as tall as it takes to cut
 * neither the name of a room nor a sentence.
 */
import { describe, expect, it } from "vitest";
import type { DrawnArea } from "../src/xray";
import { energyTileHeight } from "../src/xray-energy-fit";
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
});
