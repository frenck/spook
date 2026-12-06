/**
 * How where you are, the lenses and the views share the top of the
 * picture. Every width is the one a thing has on one line, never the one
 * the bar gives it: the answer is the same whichever way the bar is laid
 * out now, so it never flips back and forth at an edge.
 */

/** The widths that decide it, in pixels. */
export interface BarWidths {
  /** The whole bar. */
  bar: number;
  /** Where you are, on one line. */
  crumb: number;
  /** All of the lenses, also the ones a narrow bar scrolls to. */
  lenses: number;
  views: number;
  /** Between two of them. */
  gap: number;
}

/**
 * - `row`: where you are, the lenses in the middle, the views right.
 * - `row_packed`: one row still, the lenses right after where you are.
 * - `stacked`: where you are on a row of its own, the lenses and views
 *   under it.
 * - `lenses_alone`: where you are and the views, the lenses under them.
 * - `each_alone`: where you are, the views, the lenses, a row each.
 */
export type BarLayout =
  "row" | "row_packed" | "stacked" | "lenses_alone" | "each_alone";

/** The first of the layouts that fits, from one row to a row each. */
export const barLayout = ({
  bar,
  crumb,
  lenses,
  views,
  gap,
}: BarWidths): BarLayout => {
  const side = (bar - lenses - 2 * gap) / 2;
  if (side >= Math.max(crumb, views)) {
    return "row";
  }

  if (crumb + gap + lenses + gap + views <= bar) {
    return "row_packed";
  }

  if (lenses + gap + views <= bar) {
    return "stacked";
  }

  if (crumb + gap + views <= bar) {
    return "lenses_alone";
  }

  return "each_alone";
};
