/**
 * Whether the legend under a picture shares the bottom row of its frame
 * with the buttons there, More and the zoom. Every width is the one a
 * thing has on one line, never the one the row gives it now: the answer
 * is the same whichever way the row is laid out, so it never flips back
 * and forth at an edge. Like `barLayout` over the picture.
 */

/** The widths that decide it, in pixels. */
export interface FrameRowWidths {
  /** The row, inside the frame's padding. */
  row: number;
  /** The legend, every item of it on one line. */
  legend: number;
  /** Each button that shares the row: More below, More to the right, the zoom. */
  buttons: readonly number[];
  /** Between two of them. */
  gap: number;
}

/**
 * Only when the legend fits beside the buttons whole, on one line. Else
 * it gets a line of its own, its words wrapped: squeezed beside them it
 * was cut at the edge of a phone.
 */
export const legendShares = ({
  row,
  legend,
  buttons,
  gap,
}: FrameRowWidths): boolean =>
  buttons.reduce((sum, button) => sum + gap + button, legend) <= row;
