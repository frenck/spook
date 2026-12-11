/**
 * How tall a room is on the page of one automation or script: an icon per
 * thing it touches there, with room above for its marks, and its sentence
 * as tall as the page measured it. A room it does not come to is only its
 * name: faded, never left out, so the house stays the house.
 *
 * The same areas, in the same order, on the same storeys as Rooms: only
 * their heights change. Plain arithmetic, like `usesSizes`.
 */
import {
  COLUMN_WIDTH,
  nameHeight,
  saidKey,
  type DrawnArea,
  type Sizes,
} from "./xray";
import type { PlaceReading } from "./xray-place";

/** An icon of a thing. */
export const PLACE_CHIP = 28;
/** A mark on its corner, one per role. */
export const PLACE_MARK = 15;
/** Between two marks of one icon. */
export const PLACE_MARK_GAP = 1;
/** How far the marks stick out past the right edge of their icon. */
export const PLACE_MARK_OVERHANG = 10;

/** How wide the marks of this many roles are. */
export const placeMarksWidth = (roles: number): number =>
  roles * PLACE_MARK + (roles - 1) * PLACE_MARK_GAP;

/** Between the marks of two neighbours: apart, so each reads as its own. */
export const PLACE_MARKS_APART = 4;

/**
 * Between two icons side by side: wide enough that the marks of two
 * neighbours with every role never lie on each other. The marks stick out
 * past the right edge, and three of them reach back past the left edge.
 */
export const PLACE_CHIP_GAP_X =
  placeMarksWidth(3) - PLACE_CHIP + PLACE_MARKS_APART;
/** Between two rows of icons: the marks of the row below stick up into it. */
export const PLACE_CHIP_GAP_Y = 12;

/** What a tile takes off its width: padding and the border. */
const TILE_INSET = 2 * 12 + 2 * 1;
// The share right of a name, like "12 of 14": its `ps-1` and a wide one at
// 13 px, so a name never runs under it.
const SHARE_WIDTH = 4 + 8 * 8;
/** The same for No room yet, with its thicker dashed border. */
const CORNER_INSET = 2 * 12 + 2 * 1.5;

/** The line under the icons, a first guess at two lines at most. */
const SAY_LINE = 17;
const SAY_CHARACTER = 6.8;
const SAY_LINES = 2;

const chipsIn = (width: number, inset: number): number =>
  Math.max(
    1,
    Math.floor(
      (width - inset + PLACE_CHIP_GAP_X) / (PLACE_CHIP + PLACE_CHIP_GAP_X),
    ),
  );

/** How tall the icons of this many things are, in this width. */
export const placeChipsHeight = (
  count: number,
  width: number,
  inset = TILE_INSET,
): number => {
  if (count === 0) {
    return 0;
  }
  const rows = Math.ceil(count / chipsIn(width, inset));
  return rows * PLACE_CHIP + (rows - 1) * PLACE_CHIP_GAP_Y;
};

/**
 * The heights of the tiles of this page. `said` is how tall the page
 * measured what each tile says, by area, sentence and width: until it is
 * drawn, a guess from its length.
 */
export const placeSizes = (
  reading: PlaceReading,
  said: ReadonlyMap<string, number>,
): Sizes => ({
  tile: (area: DrawnArea, width: number, say: string | undefined) => {
    const touched = reading.rooms.get(area.id)?.devices.length ?? 0;
    // Padding and the name, with its share beside it: room for a wide one.
    let height =
      11 +
      nameHeight(area, width, reading.rooms.has(area.id) ? SHARE_WIDTH : 0);
    if (touched > 0) {
      // The room for the marks above the first row, and the icons.
      height += 14 + placeChipsHeight(touched, width);
    }
    if (say) {
      const guess =
        SAY_LINE *
        Math.min(
          SAY_LINES,
          Math.ceil((say.length * SAY_CHARACTER) / (width - TILE_INSET)),
        );
      height += 10 + (said.get(saidKey(area.id, say, width)) ?? guess);
    }
    // Padding and the border.
    return height + 10 + 2;
  },
  // Its name and what it touches there: a room like the others, without
  // the way to give them a room, which is another task. Only its name when
  // it touches none of them.
  corner: () => {
    const touched = reading.rooms.get(null)?.devices.length ?? 0;
    const chips =
      touched > 0
        ? 14 + placeChipsHeight(touched, COLUMN_WIDTH, CORNER_INSET)
        : 0;
    // Padding, the name, its share on a line of its own, and the border.
    return 11 + 20 + 20 + chips + 10 + 3;
  },
});
