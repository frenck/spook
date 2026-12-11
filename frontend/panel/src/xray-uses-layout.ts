/**
 * How tall a tile of the What uses it lens is: an icon per thing instead of
 * a square, with room above each for the number of a thing used by a lot,
 * and the line at its foot as tall as the page measured it.
 *
 * The same areas, in the same order, on the same storeys as Rooms: only
 * their heights change. Plain arithmetic, like `layoutHome`: no text is
 * measured here, the page measures what it says once drawn.
 */
import {
  COLUMN_WIDTH,
  countWidth,
  nameHeight,
  saidKey,
  type DrawnArea,
  type Sizes,
} from "./xray";

/** An icon of a thing. */
export const CHIP = 22;
/** Between two icons side by side. */
export const CHIP_GAP_X = 6;
/** Between two rows of icons: the number of the one below sticks up into it. */
export const CHIP_GAP_Y = 8;

/** What a tile takes off its width: padding and the border. */
const TILE_INSET = 2 * 12 + 2 * 1;
/** The same for No room yet, with its thicker dashed border. */
const CORNER_INSET = 2 * 12 + 2 * 1.5;

/** The line under the icons: one line is 15 high, a first guess two at most. */
const SAY_LINE = 15;
const SAY_CHARACTER = 6.3;
const SAY_LINES = 2;

/** How many icons fit next to each other in a box this wide. */
export const chipsIn = (width: number, inset = TILE_INSET): number =>
  Math.max(1, Math.floor((width - inset + CHIP_GAP_X) / (CHIP + CHIP_GAP_X)));

/** How tall the icons of this many things are, in this width. */
export const chipsHeight = (
  count: number,
  width: number,
  inset = TILE_INSET,
): number => {
  if (count === 0) {
    // The words that say there is nothing in it.
    return SAY_LINE;
  }

  const rows = Math.ceil(count / chipsIn(width, inset));
  return rows * CHIP + (rows - 1) * CHIP_GAP_Y;
};

/**
 * The heights of the tiles of this lens. `said` is how tall the page
 * measured what each tile says, by area, sentence and width: until it is
 * drawn, a guess from its length.
 */
export const usesSizes = (said: ReadonlyMap<string, number>): Sizes => ({
  tile: (area: DrawnArea, width: number, say: string | undefined) => {
    // Padding, the name, the room for a number above the first row.
    let height =
      11 +
      nameHeight(area, width, countWidth(area.devices.length)) +
      12 +
      chipsHeight(area.devices.length, width);
    if (say) {
      const guess =
        SAY_LINE *
        Math.min(
          SAY_LINES,
          Math.ceil((say.length * SAY_CHARACTER) / (width - TILE_INSET)),
        );
      height += 8 + (said.get(saidKey(area.id, say, width)) ?? guess);
    }
    // Padding and the border.
    return height + 10 + 2;
  },
  // Its name, its icons, and the way to give them a room at its foot.
  corner: (count: number) =>
    11 + 20 + 12 + chipsHeight(count, COLUMN_WIDTH, CORNER_INSET) + 30,
});
