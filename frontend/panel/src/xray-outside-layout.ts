/**
 * Where what is marked outside goes, apart from the house: in a column
 * beside it, on the same ground, or in rows under it. One way for every
 * picture of the house, whichever draws the storeys: `layoutLook` for the
 * whole home, `layoutHome` for the page of an automation or script.
 *
 * Marked outside is Spook's word, read as the overview says it: an area is
 * outside itself or by its floor. It changes where an area is drawn, never
 * what a floor counts.
 */
import type {
  Box,
  DrawnArea,
  DrawnFloor,
  Home,
  Layout,
  OutsideGroup,
  PlacedTile,
  SayOf,
  Sizes,
} from "./xray";

/** A storey of the house, or a part of Outside: a floor and its areas. */
export interface FloorPart {
  floor: DrawnFloor | undefined;
  areas: DrawnArea[];
}

/** A home split in what is in the house, what is outside, and the rest. */
export interface Apart {
  /** The floors not marked outside, with their areas inside. */
  storeys: FloorPart[];
  /** Outside: its floors top first, then what is on no floor, last. */
  outside: FloorPart[];
  /** Not on a floor, and not outside. */
  loose: DrawnArea[];
  /** An area went outside, so a storey can have nothing left inside. */
  wentOutside: boolean;
}

/**
 * The storeys, Outside, and Not on a floor of this home. With `apart` off,
 * an area marked outside stays in its storey, and nothing is outside.
 */
export const apartOf = (home: Home, apart: boolean): Apart => {
  const isOutside = (area: DrawnArea) => apart && area.outside;
  const hasFloors = home.floors.length > 0;

  // Without floors, every area inside is in the house, on one storey with
  // no name.
  const storeys: FloorPart[] = hasFloors
    ? home.floors
        .filter((floor) => !(apart && floor.outside))
        .map((floor) => ({
          floor,
          areas: floor.areas.filter((area) => !isOutside(area)),
        }))
    : [
        {
          floor: undefined,
          areas: home.loose.filter((area) => !isOutside(area)),
        },
      ];
  const lone = home.loose.filter(isOutside);
  const outside: FloorPart[] = [
    ...home.floors
      .map((floor) => ({ floor, areas: floor.areas.filter(isOutside) }))
      .filter(
        ({ floor, areas }) => (apart && floor.outside) || areas.length > 0,
      ),
    ...(lone.length > 0 ? [{ floor: undefined, areas: lone }] : []),
  ];
  const wentOutside = outside.some((part) => part.areas.length > 0);

  // With every floor marked outside, the house keeps one storey with no
  // name, to say its areas went outside. Only when one did: a storey that
  // says nothing is a blank in the picture, like on the page of an empty
  // floor marked outside. Its part under Outside says it has no areas.
  if (storeys.length === 0 && wentOutside) {
    storeys.push({ floor: undefined, areas: [] });
  }

  return {
    storeys,
    outside,
    loose: hasFloors ? home.loose.filter((area) => !isOutside(area)) : [],
    wentOutside,
  };
};

/**
 * A storey that had areas, all of them outside now, says so. The storey
 * with no name only when an area went outside.
 */
export const saysNothingInside = (
  apart: Apart,
  floor: DrawnFloor | undefined,
): boolean => (floor ? floor.areas.length > 0 : apart.wentOutside);

/**
 * The words over what is outside: the title, and under it a sentence as
 * long as it gets in any language, the five lines it takes in the column
 * beside the house of Rooms. Room for all of it at any width, so it never
 * runs into the first area under it.
 */
const OUTSIDE_TITLE = 22 + 4;
const OUTSIDE_SENTENCE = 5 * 150;
const OUTSIDE_LINE = 17;
export const outsideHead = (inner: number): number =>
  OUTSIDE_TITLE + Math.ceil(OUTSIDE_SENTENCE / inner) * OUTSIDE_LINE;

/** The name of a floor over its areas outside. */
const CAPTION = 28;
/**
 * A note under that name, like the rail's: its gap, and two lines in the
 * narrow column, padding and border included. See `.xray-rail-note`.
 */
const CAPTION_NOTE = 4 + 2 * 18;
/** Between the floors outside, and under the head. */
const PART_GAP = 14;
/**
 * Under the last row of a floor outside, to the next: a row's gap at
 * least, like a storey's, so what a lens runs in the gap under a row keeps
 * clear of the next floor's name.
 */
const partGapOf = (rowGap: number | undefined): number =>
  Math.max(PART_GAP, (rowGap ?? 0) + 2);
/** A floor outside with no areas yet: a line of words. */
const EMPTY_HEIGHT = 72;
/** The shortest an area outside is drawn. */
const MIN_TILE = 84;

/** How the name of each floor goes over its areas outside: see `LookOptions`. */
export interface CaptionOptions {
  captions?: boolean;
  floorNote?: (floor: DrawnFloor) => boolean;
}

/**
 * How tall the name of a floor over its areas outside is: none for the
 * areas on no floor, and none when the name says nothing. Its note only
 * for a floor marked outside: any other has it on its rail already.
 */
export const captionHeight = (
  { floor, areas }: FloorPart,
  { captions = true, floorNote = () => false }: CaptionOptions = {},
): number => {
  if (!floor) {
    return 0;
  }

  const note = floor.outside && floorNote(floor);
  if (!captions && !(floor.outside && (areas.length === 0 || note))) {
    return 0;
  }
  return CAPTION + (note ? CAPTION_NOTE : 0);
};

/** The name of a part and its empty box, from `top` down. */
const partHead = (
  part: FloorPart,
  x: number,
  top: number,
  width: number,
  caption: number,
) => {
  const name: Box | undefined =
    caption > 0 ? { x, y: top, width, height: caption } : undefined;
  const empty: Box | undefined =
    part.areas.length === 0
      ? { x, y: top + caption, width, height: EMPTY_HEIGHT }
      : undefined;
  return {
    caption: name,
    empty,
    height: caption + (empty ? EMPTY_HEIGHT : 0),
  };
};

/**
 * Outside in a column beside the house, on the ground, like a garden: its
 * areas in rows of `columns`, read across and then down, the head over
 * them. A row is as tall as its tallest area. Undefined when the head
 * would reach above `ceiling`: the column is taller than the wall.
 */
export const outsideBeside = (
  tiles: PlacedTile[],
  parts: readonly FloorPart[],
  options: {
    /** Where the column starts, and how wide one area in it is. */
    x: number;
    areaWidth: number;
    /** How many areas side by side, and between two of them. */
    columns: number;
    gap: number;
    /** Where the column ends, over the ground. */
    bottom: number;
    /** The highest its head may reach. */
    ceiling: number;
    rowGap: number;
    sizes: Sizes;
    sayOf: SayOf;
    captionHeight: (part: FloorPart) => number;
  },
): OutsideGroup | undefined => {
  const { x, areaWidth, columns, gap, rowGap, sizes, sayOf } = options;
  const partGap = partGapOf(rowGap);
  const width = columns * areaWidth + (columns - 1) * gap;
  const tileHeightOf = (area: DrawnArea) =>
    Math.max(MIN_TILE, sizes.tile(area, areaWidth, sayOf(area)));
  const rowsOf = (areas: readonly DrawnArea[]) =>
    Array.from({ length: Math.ceil(areas.length / columns) }, (_, index) =>
      areas.slice(index * columns, (index + 1) * columns),
    );
  const rowHeight = (row: readonly DrawnArea[]) =>
    Math.max(...row.map(tileHeightOf));
  const partHeight = (part: FloorPart) =>
    options.captionHeight(part) +
    (part.areas.length > 0
      ? rowsOf(part.areas).reduce(
          (sum, row, index) => sum + (index > 0 ? rowGap : 0) + rowHeight(row),
          0,
        )
      : EMPTY_HEIGHT);
  const columnHeight = parts.reduce(
    (sum, part, index) => sum + (index > 0 ? partGap : 0) + partHeight(part),
    0,
  );
  const headHeight = outsideHead(width);
  const columnTop = options.bottom - columnHeight;
  const headTop = columnTop - headHeight - PART_GAP;
  if (headTop < options.ceiling) {
    return undefined;
  }

  let at = columnTop;
  const placed = parts.map((part) => {
    const head = partHead(part, x, at, width, options.captionHeight(part));
    at += head.height;
    const rows = rowsOf(part.areas);
    rows.forEach((row, index) => {
      const height = rowHeight(row);
      row.forEach((area, column) => {
        tiles.push({
          area,
          x: x + column * (areaWidth + gap),
          y: at,
          width: areaWidth,
          height,
          outside: true,
          say: sayOf(area),
        });
      });
      at += height + (index < rows.length - 1 ? rowGap : 0);
    });
    at += partGap;
    return {
      floor: part.floor,
      caption: head.caption,
      areas: part.areas.map((area) => area.id),
      empty: head.empty,
    };
  });
  return {
    head: { x, y: headTop, width, height: headHeight },
    beside: true,
    parts: placed,
  };
};

/**
 * Outside in rows under the house, from `top` down: the head, then each
 * part, its name over its areas. `placeRows` lays the areas of a part out
 * the way the house lays out its rooms, and says how tall they are.
 * Returns where it ends.
 */
export const outsideUnder = (
  parts: readonly FloorPart[],
  options: {
    x: number;
    top: number;
    width: number;
    captionHeight: (part: FloorPart) => number;
    /** From one row of areas to the next, when a lens asks for more. */
    rowGap?: number;
    placeRows: (part: FloorPart, index: number, top: number) => number;
  },
): { group: OutsideGroup; bottom: number } => {
  const { x, width } = options;
  const partGap = partGapOf(options.rowGap);
  const headHeight = outsideHead(width);
  const head = { x, y: options.top, width, height: headHeight };
  let top = options.top + headHeight + PART_GAP;
  const placed = parts.map((part, index) => {
    const named = partHead(part, x, top, width, options.captionHeight(part));
    top += named.height;
    if (part.areas.length > 0) {
      top += options.placeRows(part, index, top);
    }
    top += partGap;
    return {
      floor: part.floor,
      caption: named.caption,
      areas: part.areas.map((area) => area.id),
      empty: named.empty,
    };
  });
  return {
    group: { head, beside: false, parts: placed },
    bottom: top - partGap,
  };
};

/**
 * Beside the house when it fits: one area wide, or two when one under the
 * other is taller than the wall. Two wide costs room: it only wins when
 * the picture is no taller than with everything outside under the house.
 * `draw` lays the whole picture out either way, undefined when Outside
 * does not fit beside it.
 */
export const besideOrUnder = (
  draw: (beside: boolean, columns?: number) => Layout | undefined,
): Layout => {
  const oneWide = draw(true);
  if (oneWide) {
    return oneWide;
  }

  const under = draw(false)!;
  const twoWide = draw(true, 2);
  return twoWide && twoWide.height <= under.height ? twoWide : under;
};
