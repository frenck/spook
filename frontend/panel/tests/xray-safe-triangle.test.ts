/**
 * Whether a mouse that left a line is still on its way to the line's card:
 * in the triangle from where it left to the card's facing corners, or on it.
 */
import { describe, expect, it } from "vitest";
import {
  insideSafeTriangle,
  onBox,
  type Box,
  type Point,
} from "../src/xray-safe-triangle";

/** A card under the picture, 400 wide, from 400 down to 480. */
const UNDER: Box = { left: 0, top: 400, right: 400, bottom: 480 };
/** Where the mouse left a line, over the middle of it. */
const LEFT_AT: Point = { x: 200, y: 100 };

describe("the way from a line to its card", () => {
  it("holds on the way down, on the card, and where the pointer left", () => {
    expect(insideSafeTriangle(LEFT_AT, UNDER, { x: 200, y: 300 })).toBe(true);
    expect(insideSafeTriangle(LEFT_AT, UNDER, { x: 20, y: 390 })).toBe(true);
    expect(insideSafeTriangle(LEFT_AT, UNDER, { x: 390, y: 470 })).toBe(true);
    expect(insideSafeTriangle(LEFT_AT, UNDER, LEFT_AT)).toBe(true);
    // The edges count.
    expect(insideSafeTriangle(LEFT_AT, UNDER, { x: 0, y: 400 })).toBe(true);
    expect(insideSafeTriangle(LEFT_AT, UNDER, { x: 400, y: 480 })).toBe(true);
  });

  it("lets go beside the way, past the card and away from it", () => {
    // Sideways, near where it left: heading for another line.
    expect(insideSafeTriangle(LEFT_AT, UNDER, { x: 260, y: 110 })).toBe(false);
    // Up, away from the card.
    expect(insideSafeTriangle(LEFT_AT, UNDER, { x: 200, y: 90 })).toBe(false);
    // Past the card's side, level with it.
    expect(insideSafeTriangle(LEFT_AT, UNDER, { x: 420, y: 440 })).toBe(false);
    // Under the card.
    expect(insideSafeTriangle(LEFT_AT, UNDER, { x: 200, y: 490 })).toBe(false);
  });

  it("holds nothing for a card with no size, not measured yet", () => {
    for (const card of [
      { left: 0, top: 400, right: 0, bottom: 400 },
      { left: 0, top: 400, right: 400, bottom: 400 },
      { left: 0, top: 400, right: 0, bottom: 480 },
    ]) {
      expect(insideSafeTriangle(LEFT_AT, card, { x: 200, y: 300 })).toBe(false);
      expect(insideSafeTriangle(LEFT_AT, card, LEFT_AT)).toBe(false);
      expect(insideSafeTriangle(LEFT_AT, card, { x: 0, y: 400 })).toBe(false);
    }
  });

  it("holds only the card when the pointer left the line on the card", () => {
    // A phone's card floats over the picture, over lines under it.
    const from = { x: 100, y: 440 };
    expect(insideSafeTriangle(from, UNDER, from)).toBe(true);
    expect(insideSafeTriangle(from, UNDER, { x: 390, y: 410 })).toBe(true);
    expect(insideSafeTriangle(from, UNDER, { x: 100, y: 390 })).toBe(false);
    expect(insideSafeTriangle(from, UNDER, { x: 100, y: 500 })).toBe(false);
  });

  it("holds the way up to a card above the line, by its bottom edge", () => {
    const above: Box = { left: 0, top: 20, right: 400, bottom: 100 };
    const from = { x: 200, y: 400 };
    expect(insideSafeTriangle(from, above, { x: 200, y: 200 })).toBe(true);
    expect(insideSafeTriangle(from, above, { x: 20, y: 110 })).toBe(true);
    expect(insideSafeTriangle(from, above, { x: 200, y: 60 })).toBe(true);
    // Down, away from it.
    expect(insideSafeTriangle(from, above, { x: 200, y: 410 })).toBe(false);
  });

  it("holds the way across to a card beside the line, by its near side", () => {
    const beside: Box = { left: 600, top: 100, right: 800, bottom: 300 };
    const from = { x: 200, y: 200 };
    expect(insideSafeTriangle(from, beside, { x: 500, y: 200 })).toBe(true);
    expect(insideSafeTriangle(from, beside, { x: 590, y: 110 })).toBe(true);
    expect(insideSafeTriangle(from, beside, { x: 500, y: 50 })).toBe(false);
  });

  it("holds a straight way to the card's side from diagonally above it", () => {
    // Right of the card and above it: the path to its right side passes
    // below its top edge before it gets there.
    const from = { x: 500, y: 100 };
    const to = { x: 390, y: 450 };
    for (let step = 0; step <= 10; step += 1) {
      const at = {
        x: from.x + ((to.x - from.x) * step) / 10,
        y: from.y + ((to.y - from.y) * step) / 10,
      };
      expect(insideSafeTriangle(from, UNDER, at)).toBe(true);
    }
    // Just past the card's right side, level with it: still the way.
    expect(insideSafeTriangle(from, UNDER, { x: 402, y: 410 })).toBe(true);
  });

  it("holds the same from the other three diagonals", () => {
    const card: Box = { left: 400, top: 400, right: 600, bottom: 500 };
    const ways: [Point, Point][] = [
      // From above left, to the left side.
      [
        { x: 100, y: 100 },
        { x: 410, y: 480 },
      ],
      // From below left, to the left side.
      [
        { x: 100, y: 800 },
        { x: 410, y: 420 },
      ],
      // From below right, to the right side.
      [
        { x: 900, y: 800 },
        { x: 590, y: 420 },
      ],
    ];
    for (const [from, to] of ways) {
      for (let step = 0; step <= 10; step += 1) {
        const at = {
          x: from.x + ((to.x - from.x) * step) / 10,
          y: from.y + ((to.y - from.y) * step) / 10,
        };
        expect(insideSafeTriangle(from, card, at)).toBe(true);
      }
    }
  });

  it("still lets go from a diagonal when the mouse heads away", () => {
    const from = { x: 500, y: 100 };
    // Up, away from the card.
    expect(insideSafeTriangle(from, UNDER, { x: 500, y: 90 })).toBe(false);
    // Right, away from it.
    expect(insideSafeTriangle(from, UNDER, { x: 520, y: 100 })).toBe(false);
    // Past the card's far corner, under it.
    expect(insideSafeTriangle(from, UNDER, { x: 200, y: 490 })).toBe(false);
  });

  it("says the same in any frame: the three are client coordinates of one moment", () => {
    // A scroll moves the leave point, the card and the pointer alike, a
    // zoom scales them alike: the answer stays. The composable ends the
    // way on a scroll, a pan or a zoom, so it never mixes two frames.
    const points: Point[] = [
      { x: 200, y: 300 },
      { x: 260, y: 110 },
      { x: 20, y: 390 },
      { x: 420, y: 440 },
    ];
    const moved = (point: Point, dx: number, dy: number, scale: number) => ({
      x: point.x * scale + dx,
      y: point.y * scale + dy,
    });
    const movedBox = (box: Box, dx: number, dy: number, scale: number) => ({
      left: box.left * scale + dx,
      top: box.top * scale + dy,
      right: box.right * scale + dx,
      bottom: box.bottom * scale + dy,
    });
    for (const [dx, dy, scale] of [
      [0, -250, 1],
      [-40, 80, 1],
      [0, 0, 2],
      [13, -7, 0.5],
    ] as const) {
      for (const at of points) {
        expect(
          insideSafeTriangle(
            moved(LEFT_AT, dx, dy, scale),
            movedBox(UNDER, dx, dy, scale),
            moved(at, dx, dy, scale),
          ),
        ).toBe(insideSafeTriangle(LEFT_AT, UNDER, at));
      }
    }
  });

  it("finds a point on a box, edges included", () => {
    expect(onBox(UNDER, { x: 0, y: 400 })).toBe(true);
    expect(onBox(UNDER, { x: 200, y: 440 })).toBe(true);
    expect(onBox(UNDER, { x: 200, y: 399 })).toBe(false);
  });
});
