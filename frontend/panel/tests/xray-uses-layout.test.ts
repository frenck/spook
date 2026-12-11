/** How tall the tiles of the What uses it lens are. */
import { describe, expect, it } from "vitest";
import type { DrawnArea } from "../src/xray";
import {
  CHIP,
  CHIP_GAP_Y,
  chipsHeight,
  chipsIn,
  usesSizes,
} from "../src/xray-uses-layout";
import { saidKey } from "../src/xray";

const area = (count: number): DrawnArea => ({
  id: "kitchen",
  name: "Kitchen",
  icon: null,
  devices: Array.from({ length: count }, (_, index) => ({
    id: `d${index}`,
    name: `D${index}`,
    mark: "device",
    battery: null,
  })),
  unreachable: [],
  low: [],
  outside: false,
});

describe("usesSizes", () => {
  it("takes the lines a long name wraps over, never an ellipsis", () => {
    const sizes = usesSizes(new Map());
    const short = sizes.tile(area(3), 160, undefined);
    const long = sizes.tile(
      { ...area(3), name: "Bedroom of the twins under the roof" },
      160,
      undefined,
    );

    expect(long - short).toBeGreaterThanOrEqual(20);
    expect((long - short) % 20).toBe(0);
  });

  it("fits as many icons in a row as its width holds", () => {
    // 226 wide: 200 inside, 28 an icon with its gap, the last needs none.
    expect(chipsIn(226)).toBe(7);
    expect(chipsHeight(7, 226)).toBe(CHIP);
    expect(chipsHeight(8, 226)).toBe(2 * CHIP + CHIP_GAP_Y);
  });

  it("grows with what the tile says, as the page measured it", () => {
    const sizes = usesSizes(new Map());
    const bare = sizes.tile(area(3), 226, undefined);
    const guessed = sizes.tile(area(3), 226, "Used by 2 automations");
    expect(guessed - bare).toBe(8 + 15);

    const measured = usesSizes(
      new Map([[saidKey("kitchen", "Used by 2 automations", 226), 45]]),
    ).tile(area(3), 226, "Used by 2 automations");
    expect(measured - bare).toBe(8 + 45);
  });

  it("keeps a line for a room without devices", () => {
    expect(chipsHeight(0, 226)).toBe(15);
  });
});
