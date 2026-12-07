/** Where you are, the lenses and the views over the picture: how they share it. */
import { describe, expect, it } from "vitest";
import { barLayout } from "../src/xray-bar";

// The Connections room at 1600 wide: a picture 990 wide, lenses of 300,
// views of 160, a gap of 12. Each side then has (990 - 300 - 24) / 2 = 333.
const room = { bar: 990, lenses: 300, views: 160, gap: 12 };

// A phone: a bar of 358, the four lenses of a floor wider than that.
const phone = { bar: 358, lenses: 430, views: 166, gap: 12 };

describe("how the top of the picture is shared", () => {
  it("keeps one row while where you are fits beside the lenses", () => {
    expect(barLayout({ ...room, crumb: 250 })).toBe("row");
  });

  it("keeps one row with the lenses right after where you are, when the middle is too far", () => {
    expect(barLayout({ ...room, crumb: 400 })).toBe("row_packed");
  });

  it("gives where you are a row of its own when the three do not fit one row", () => {
    expect(barLayout({ ...room, crumb: 520 })).toBe("stacked");
  });

  it("decides at both edges the same way every time", () => {
    // Each side has 333 beside lenses in the middle.
    expect(barLayout({ ...room, crumb: 333 })).toBe("row");
    expect(barLayout({ ...room, crumb: 333.5 })).toBe("row_packed");
    // 506 + 12 + 300 + 12 + 160 is the whole 990.
    expect(barLayout({ ...room, crumb: 506 })).toBe("row_packed");
    expect(barLayout({ ...room, crumb: 506.5 })).toBe("stacked");
    // The same widths give the same answer, however the bar is laid out now.
    for (let time = 0; time < 3; time++) {
      expect(barLayout({ ...room, crumb: 333 })).toBe("row");
      expect(barLayout({ ...room, crumb: 506 })).toBe("row_packed");
    }
  });

  it("weighs the views too: the lenses stay in the middle only with room", () => {
    expect(barLayout({ ...room, crumb: 40, views: 340 })).toBe("row_packed");
    expect(barLayout({ ...room, crumb: 40, views: 640 })).toBe("stacked");
  });

  it("gives the lenses a row of their own when they do not fit beside the views", () => {
    // Never cut beside the views: whole on their own row, as before.
    expect(barLayout({ ...phone, crumb: 170 })).toBe("lenses_alone");
    expect(barLayout({ ...phone, crumb: 180 })).toBe("lenses_alone");
    expect(barLayout({ ...phone, crumb: 180.5 })).toBe("each_alone");
  });

  it("gives each a row when where you are is long on a phone", () => {
    expect(barLayout({ ...phone, crumb: 600 })).toBe("each_alone");
  });
});
