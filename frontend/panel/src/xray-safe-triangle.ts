/**
 * Whether a pointer is on its way to a card: inside the triangle from
 * where it left a line to the near edge of the card, or on the card. A
 * mouse that heads for a line's card crosses other lines on the way; while
 * it stays in here, the card it heads for stays (WCAG 1.4.13, hoverable).
 *
 * Every point is in client coordinates, all taken in the same frame: the
 * leave point when the pointer left the line, the card and the pointer at
 * the move that asks. The answer depends only on where the three are
 * relative to each other, so a scroll or a zoom that moves all three alike
 * changes nothing. One that moves the card but not the leave point would:
 * the caller ends the way to the card on a scroll, a pan or a zoom instead.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Whether a point is on a box, its edges included. */
export const onBox = (box: Box, at: Point): boolean =>
  at.x >= box.left &&
  at.x <= box.right &&
  at.y >= box.top &&
  at.y <= box.bottom;

/**
 * The edge of the card that faces the leave point, as two corners: the
 * top for a card under it, the bottom for one above, a side for one beside
 * it. None when the leave point is on the card: only the card counts then.
 */
const nearEdge = (from: Point, card: Box): [Point, Point] | undefined => {
  if (from.y < card.top) {
    return [
      { x: card.left, y: card.top },
      { x: card.right, y: card.top },
    ];
  }
  if (from.y > card.bottom) {
    return [
      { x: card.left, y: card.bottom },
      { x: card.right, y: card.bottom },
    ];
  }
  if (from.x < card.left) {
    return [
      { x: card.left, y: card.top },
      { x: card.left, y: card.bottom },
    ];
  }
  if (from.x > card.right) {
    return [
      { x: card.right, y: card.top },
      { x: card.right, y: card.bottom },
    ];
  }
  return undefined;
};

/** Which side of the line from `a` to `b` the point is on, by its sign. */
const side = (a: Point, b: Point, at: Point): number =>
  (b.x - a.x) * (at.y - a.y) - (b.y - a.y) * (at.x - a.x);

/**
 * Whether the pointer at `at` is still on its way from `from` to the card:
 * in the triangle, or on the card, edges included. A card with no size,
 * not measured yet, holds nothing.
 */
export const insideSafeTriangle = (
  from: Point,
  card: Box,
  at: Point,
): boolean => {
  if (!(card.right > card.left && card.bottom > card.top)) {
    return false;
  }
  if (onBox(card, at)) {
    return true;
  }

  const edge = nearEdge(from, card);
  if (!edge) {
    return false;
  }

  const [one, other] = edge;
  const sides = [
    side(from, one, at),
    side(one, other, at),
    side(other, from, at),
  ];
  return sides.every((each) => each >= 0) || sides.every((each) => each <= 0);
};
