/**
 * What a tap on the picture finds, by geometry: jsdom draws nothing, so
 * `elementsFromPoint` finds nothing. These stand in for it, the way a
 * browser does: every hit whose path runs within its stroke of the point,
 * the topmost first.
 */

type Point = [number, number];

/** Every 2 pixels along a path of M, L, Q and C, the way the lens draws them. */
export const pointsOf = (d: string): Point[] => {
  const points: Point[] = [];
  let at: Point = [0, 0];
  for (const [, command, rest] of d.matchAll(/([MLQC])([^MLQC]*)/g)) {
    const numbers = rest!
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    const ends: Point[] = [];
    for (let index = 0; index < numbers.length; index += 2) {
      ends.push([numbers[index]!, numbers[index + 1]!]);
    }
    if (command === "M") {
      at = ends[0]!;
      points.push(at);
      continue;
    }

    const controls = [at, ...ends];
    const length = controls
      .slice(1)
      .reduce(
        (sum, point, index) =>
          sum +
          Math.hypot(
            point[0] - controls[index]![0],
            point[1] - controls[index]![1],
          ),
        0,
      );
    const steps = Math.max(1, Math.ceil(length / 2));
    for (let step = 1; step <= steps; step++) {
      points.push(bezier(controls, step / steps));
    }
    at = ends[ends.length - 1]!;
  }
  return points;
};

/** A point on a Bézier curve of any order, by de Casteljau. */
const bezier = (controls: readonly Point[], t: number): Point => {
  let row = [...controls];
  while (row.length > 1) {
    row = row
      .slice(1)
      .map((point, index) => [
        row[index]![0] + (point[0] - row[index]![0]) * t,
        row[index]![1] + (point[1] - row[index]![1]) * t,
      ]);
  }
  return row[0]!;
};

/** How near a path comes to a point. */
export const nearestTo = (d: string, [x, y]: Point): number =>
  Math.min(...pointsOf(d).map(([px, py]) => Math.hypot(px - x, py - y)));

/** Half the stroke of a hit under a fine pointer, see `xray.css`. */
const REACH = 6;

/**
 * The hits of lines and trunks under a point of the picture now, the
 * topmost first: the one drawn last is on top.
 */
export const hitsAt = (root: ParentNode, point: Point): Element[] =>
  [...root.querySelectorAll("[data-xray-line-hit], [data-xray-trunk-hit]")]
    .filter((hit) => nearestTo(hit.getAttribute("d") ?? "", point) <= REACH)
    .reverse();
