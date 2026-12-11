/**
 * Whether a pointer is on its way to a card: inside the triangle from
 * where it left a line to the card's facing corners, or on the card. A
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
 * The two corners of the card the way to it spans, seen from the leave
 * point: the ends of the edge that faces it for a card straight under,
 * above or beside it. For one diagonally away, the two outer corners, so
 * the way holds both edges that face the leave point, not only one. None
 * when the leave point is on the card: only the card counts then.
 */
const facingCorners = (from: Point, card: Box): [Point, Point] | undefined => {
  const above = from.y < card.top;
  const below = from.y > card.bottom;
  const leftOf = from.x < card.left;
  const rightOf = from.x > card.right;

  // Diagonally away: the corners on either side of the near one.
  if ((above || below) && (leftOf || rightOf)) {
    const nearX = leftOf ? card.left : card.right;
    const farX = leftOf ? card.right : card.left;
    const nearY = above ? card.top : card.bottom;
    const farY = above ? card.bottom : card.top;
    return [
      { x: farX, y: nearY },
      { x: nearX, y: farY },
    ];
  }

  if (above) {
    return [
      { x: card.left, y: card.top },
      { x: card.right, y: card.top },
    ];
  }
  if (below) {
    return [
      { x: card.left, y: card.bottom },
      { x: card.right, y: card.bottom },
    ];
  }
  if (leftOf) {
    return [
      { x: card.left, y: card.top },
      { x: card.left, y: card.bottom },
    ];
  }
  if (rightOf) {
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

  const corners = facingCorners(from, card);
  if (!corners) {
    return false;
  }

  const [one, other] = corners;
  const sides = [
    side(from, one, at),
    side(one, other, at),
    side(other, from, at),
  ];
  return sides.every((each) => each >= 0) || sides.every((each) => each <= 0);
};
