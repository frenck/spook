/**
 * Where everything of the whole home goes when it reads at rest: Rooms,
 * Problems and Connections. The house as wide as the page has room for,
 * never wider. Rooms ask how wide they want to be, and a row ends where the
 * house does: what does not fit goes to the next row, so the house reads
 * down, like a page. More below leads there; More to the right never has
 * to.
 *
 * Unlike the pictures that fit the whole house in, everything outside sits
 * in one row under the house: the areas on no floor, and No room yet. And
 * the roof is a low one, the house starts right at the top.
 *
 * What is marked outside stands apart, for a lens that asks for it: in a
 * column beside the house, on the same ground, when that fits, two areas
 * wide when one is too tall and the picture gets no taller for it. Else
 * under the house, before the areas on no floor.
 *
 * On a narrow screen the name of a floor goes over its rooms, not beside
 * them: the rooms get all of the width.
 */
import {
  AIR_UNDER,
  COLUMN_WIDTH,
  GAP,
  HOUSE_X,
  minWidth,
  type Box,
  type DrawnArea,
  type DrawnFloor,
  type Home,
  type Layout,
  type Line,
  type OutsideGroup,
  type PlacedTile,
  type Rail,
  type SayOf,
  type Sizes,
} from "./xray";

/**
 * How wide a room with something to look at gets: a reason wraps over two
 * lines at most at the narrowest, and a row of them fills the house, never
 * wider than the widest.
 */
export const LOOK_NARROWEST = 240;
export const LOOK_WIDEST = 300;
/** The narrowest a room where all is fine gets, its name permitting. */
export const FINE_WIDTH = 160;
/** Narrower than this, the name of a floor goes over its rooms. */
export const COMPACT_WIDTH = 640;

/** Between the house and the edge of the picture, for the eaves. */
const EAVES = 26;
/** Inside the walls, on either side. */
const WALL_PADDING = 16;
/** Spook on the ridge, and how low the roof is. */
const GHOST_SIZE = 46;
const APEX = GHOST_SIZE + 4;
const RISE = 24;
/** Between two storeys, and around the rooms in one. */
const STOREY_GAP = 14;
/** An empty floor: a storey with only a line of words. */
const EMPTY_HEIGHT = 72;
/** The name of a floor over its rooms, on a narrow screen. */
const RAIL_ABOVE = 40;
/**
 * Beside the house, the name of a floor: right aligned in this much from
 * the left edge, see `railAt` in XrayPicture.vue.
 */
const RAIL_WIDTH = 104;
/**
 * The words over what is outside, under the house: the title, and under it
 * a sentence as long as it gets in any language, the five lines it takes in
 * the column beside the house of Rooms. Room for all of it at any width, so
 * it never runs into the first area under it.
 */
const OUTSIDE_TITLE = 22 + 4;
const OUTSIDE_SENTENCE = 5 * 150;
const OUTSIDE_LINE = 17;
const outsideHead = (inner: number): number =>
  OUTSIDE_TITLE + Math.ceil(OUTSIDE_SENTENCE / inner) * OUTSIDE_LINE;

/** How wide a room would like to be, at most the room in the house. */
const widthOf = (
  area: DrawnArea,
  wantsALook: (area: DrawnArea) => boolean,
  inner: number,
): number =>
  Math.min(
    inner,
    wantsALook(area)
      ? Math.max(lookWidth(inner), minWidth(area))
      : Math.max(FINE_WIDTH, minWidth(area)),
  );

/**
 * As many rooms with something to look at side by side as fit at their
 * narrowest, then as wide as fills the row. On a phone: one, as wide as
 * the house.
 */
export const lookWidth = (inner: number): number => {
  const columns = Math.max(
    1,
    Math.floor((inner + GAP) / (LOOK_NARROWEST + GAP)),
  );
  return Math.min(
    LOOK_WIDEST,
    Math.max(inner / columns - (GAP * (columns - 1)) / columns, 0),
    inner,
  );
};

interface Placed {
  area: DrawnArea;
  x: number;
  width: number;
}

/** Rooms side by side in their order, a new row where the width ends. */
const rows = (
  areas: readonly DrawnArea[],
  inner: number,
  wantsALook: (area: DrawnArea) => boolean,
): Placed[][] => {
  const result: Placed[][] = [];
  let row: Placed[] = [];
  let x = 0;
  for (const area of areas) {
    const width = widthOf(area, wantsALook, inner);
    if (row.length > 0 && x + width > inner) {
      result.push(row);
      row = [];
      x = 0;
    }
    row.push({ area, x, width });
    x += width + GAP;
  }
  if (row.length > 0) {
    result.push(row);
  }
  return result;
};

const rowWidth = (row: readonly Placed[]): number => {
  const last = row[row.length - 1];
  return last ? last.x + last.width : 0;
};

/** Between the house and the column of what is outside, beside it. */
const COLUMN_GAP = 48;
/** The name of a floor over its areas outside. */
const CAPTION = 28;
/**
 * A note under that name, like the rail's: its gap, and two lines in the
 * narrow column, padding and border included. See `.xray-rail-note`.
 */
const CAPTION_NOTE = 4 + 2 * 18;
/** Between the floors outside, and between what is outside and the rest. */
const PART_GAP = 14;
const UNDER_GAP = 24;

/** What a lens draws apart from the house. */
export interface LookOptions {
  /**
   * What is marked outside stands beside the house, or under it when it
   * does not fit there. Off, an area marked outside stays in its storey.
   */
  outsideBeside?: boolean;
  /**
   * The name of each floor over its areas outside. Off on the page of one
   * floor: every area outside is of that floor, the name says nothing. A
   * floor marked outside keeps it there when it says something after all:
   * that it has no areas yet, or its note. Without a storey it has no rail
   * to carry either.
   */
  outsideCaptions?: boolean;
  /**
   * The floors with a note under their name, like Problems' repairs on a
   * floor itself: their name outside gets the room for it.
   */
  floorNote?: (floor: DrawnFloor) => boolean;
  /**
   * What is outside always under the house, never beside it: the picture a
   * column beside the house is measured against.
   */
  outsideUnder?: boolean;
}

/**
 * The whole home for a picture `frame` pixels wide. `wantsALook` says which
 * rooms have something in them: they get the width for their lines or
 * squares, the rest less. `sayOf` is what a tile says under its squares, in
 * Rooms; the other lenses say nothing there.
 */
export const layoutLook = (
  home: Home,
  sizes: Sizes,
  frame: number,
  wantsALook: (area: DrawnArea) => boolean,
  sayOf: SayOf = () => undefined,
  options: LookOptions = {},
): Layout => {
  const compact = frame < COMPACT_WIDTH;
  const rowGap = sizes.rowGap ?? GAP;
  // What a lens draws beside the rooms keeps clear of a floor's name
  // beside the house, and on a phone of the edge of the picture: the
  // house moves over, and the picture ends further right.
  const gutter = sizes.gutter ?? 0;
  const x0 = compact
    ? Math.max(EAVES, gutter - WALL_PADDING)
    : Math.max(HOUSE_X, RAIL_WIDTH + gutter - WALL_PADDING);
  const beyond = Math.max(0, gutter - WALL_PADDING - EAVES);
  // The house as wide as the frame, less the rail and the eaves.
  const most = Math.max(
    FINE_WIDTH + 2 * WALL_PADDING,
    frame - x0 - EAVES - beyond - 2 * 24,
  );
  const mostInner = most - 2 * WALL_PADDING;

  // Marked outside is Spook's word, read as the overview says it: an area
  // is outside itself or by its floor. It changes where an area is drawn,
  // never what a floor counts.
  const apart = options.outsideBeside === true;
  const captions = options.outsideCaptions ?? true;
  const floorNote = options.floorNote ?? (() => false);
  const isOutside = (area: DrawnArea) => apart && area.outside;
  const hasFloors = home.floors.length > 0;

  // The storeys: the floors not marked outside, with their areas inside.
  // Without floors, every area inside is in the house, on one storey with
  // no name.
  const storeyAreas: { floor: DrawnFloor | undefined; areas: DrawnArea[] }[] =
    hasFloors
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
  // Outside: its floors top first, then what is on no floor, last.
  const lone = home.loose.filter(isOutside);
  const outsideParts: { floor: DrawnFloor | undefined; areas: DrawnArea[] }[] =
    [
      ...home.floors
        .map((floor) => ({ floor, areas: floor.areas.filter(isOutside) }))
        .filter(
          ({ floor, areas }) => (apart && floor.outside) || areas.length > 0,
        ),
      ...(lone.length > 0 ? [{ floor: undefined, areas: lone }] : []),
    ];
  // Not on a floor: under the house, as ever.
  const loose = hasFloors ? home.loose.filter((area) => !isOutside(area)) : [];

  // With every floor marked outside, the house keeps one storey with no
  // name, to say its areas went outside. Only when one did: a storey that
  // says nothing is a blank in the picture, like on the page of an empty
  // floor marked outside. Its part under Outside says it has no areas.
  const wentOutside = outsideParts.some((part) => part.areas.length > 0);
  if (storeyAreas.length === 0 && wentOutside) {
    storeyAreas.push({ floor: undefined, areas: [] });
  }

  // How tall the name of a floor over its areas outside is: none for the
  // areas on no floor, and none when the name says nothing. Its note only
  // for a floor marked outside: any other has it on its rail already.
  const captionHeight = ({ floor, areas }: (typeof outsideParts)[number]) => {
    if (!floor) {
      return 0;
    }

    const note = floor.outside && floorNote(floor);
    if (!captions && !(floor.outside && (areas.length === 0 || note))) {
      return 0;
    }
    return CAPTION + (note ? CAPTION_NOTE : 0);
  };

  // A storey that had areas, all of them outside now, says so. The storey
  // with no name only when an area went outside.
  const saysNothingInside = (floor: DrawnFloor | undefined) =>
    floor ? floor.areas.length > 0 : wentOutside;

  // The column is as narrow as its areas read: a room with something to
  // look at at its narrowest, the rest at the width of a fine room.
  const narrowest = (area: DrawnArea) =>
    Math.max(wantsALook(area) ? LOOK_NARROWEST : FINE_WIDTH, minWidth(area));
  const columnWidth = Math.max(
    FINE_WIDTH,
    ...outsideParts.flatMap((part) => part.areas).map(narrowest),
  );
  // What stands as wide as the house: each storey, and Not on a floor.
  const houseGroups = [...storeyAreas.map((storey) => storey.areas), loose];
  // Rooms side by side somewhere in one of them: the house beside the
  // column keeps that, never a tower of one room wide to make it fit.
  const sideBySide = (placed: readonly Placed[][]) =>
    placed.some((row) => row.length > 1);
  // And never narrower than its widest room reads, at its narrowest.
  const widestRoom = Math.max(FINE_WIDTH, ...houseGroups.flat().map(narrowest));

  /** Rows of rooms from here down. Returns how tall they are. */
  const place = (
    tiles: PlacedTile[],
    placed: readonly Placed[][],
    x: number,
    top: number,
    options: { minHeight: number; outside: boolean },
  ): number => {
    let y = top;
    for (const row of placed) {
      const height = Math.max(
        options.minHeight,
        ...row.map((each) =>
          sizes.tile(each.area, each.width, sayOf(each.area)),
        ),
      );
      for (const each of row) {
        tiles.push({
          area: each.area,
          x: x + each.x,
          y,
          width: each.width,
          height,
          outside: options.outside,
          say: sayOf(each.area),
        });
      }
      y += height + rowGap;
    }
    return y - rowGap - top;
  };

  /**
   * The home with what is outside beside the house, or under it. Beside it
   * only when the column is no taller than the wall, the house keeps the
   * width of its widest room, and every storey, and Not on a floor, that has
   * rooms side by side keeps them so: undefined when it does not. The column
   * is `columns` areas wide, side by side, read across and then down.
   */
  const draw = (beside: boolean, columns = 1): Layout | undefined => {
    const outsideWidth = columns * columnWidth + (columns - 1) * GAP;
    const houseInner = beside
      ? mostInner - outsideWidth - COLUMN_GAP
      : mostInner;
    if (beside && houseInner < widestRoom) {
      return undefined;
    }

    const storeys = storeyAreas.map(({ floor, areas }) => ({
      floor,
      rows: rows(areas, houseInner, wantsALook),
    }));
    if (
      beside &&
      houseGroups.some(
        (areas) =>
          sideBySide(rows(areas, mostInner, wantsALook)) &&
          !sideBySide(rows(areas, houseInner, wantsALook)),
      )
    ) {
      return undefined;
    }
    // Packed like the rooms of the house, on a phone too: an area is as
    // wide outside as it would be inside.
    const outsideRows = beside
      ? []
      : outsideParts.map((part) => rows(part.areas, houseInner, wantsALook));
    const looseRows = rows(loose, houseInner, wantsALook);

    // No wider than its widest row: a small home is a small house.
    const widest = Math.max(
      0,
      ...storeys.flatMap((storey) => storey.rows.map(rowWidth)),
      ...outsideRows.flat().map(rowWidth),
      ...looseRows.map(rowWidth),
      home.noRoom.length > 0 ? COLUMN_WIDTH : 0,
    );
    const inner = Math.min(houseInner, Math.max(widest, 2 * FINE_WIDTH + GAP));
    const width = inner + 2 * WALL_PADDING;

    const tiles: PlacedTile[] = [];
    const rails: Rail[] = [];
    const lines: Line[] = [];
    const emptyFloors: Layout["emptyFloors"] = [];
    const nothingInside: NonNullable<Layout["nothingInside"]> = [];

    const eaves = APEX + RISE;
    let y = eaves + STOREY_GAP;
    // A wider gap under the rows, under the last row of a floor too. On a
    // phone the name of the next floor is right under it: what runs in the
    // gutter along the walls keeps clear of it there too.
    const storeyGap = Math.max(
      STOREY_GAP,
      rowGap + 2,
      compact ? (rowGap + gutter) / 2 : 0,
    );
    storeys.forEach(({ floor, rows: placed }, index) => {
      const head = compact && floor ? RAIL_ABOVE : 0;
      let height = EMPTY_HEIGHT;
      if (placed.length > 0) {
        height =
          head +
          place(tiles, placed, x0 + WALL_PADDING, y + head, {
            minHeight: 84,
            outside: false,
          });
      } else if (apart && saysNothingInside(floor)) {
        height = head + EMPTY_HEIGHT;
        nothingInside.push({
          x: x0 + WALL_PADDING,
          y: y + head,
          width: inner,
          height: EMPTY_HEIGHT,
          floor,
        });
      } else if (floor) {
        height = head + EMPTY_HEIGHT;
        emptyFloors.push({
          x: x0 + WALL_PADDING,
          y: y + head,
          width: inner,
          height: EMPTY_HEIGHT,
          floor,
        });
      }
      if (floor) {
        rails.push(
          compact
            ? { floor, y, above: { x: x0 + WALL_PADDING, width: inner } }
            : { floor, y: y + height / 2 },
        );
      }
      y += height + storeyGap;
      if (index < storeys.length - 1) {
        lines.push({
          d: `M${x0} ${y - storeyGap / 2}H${x0 + width}`,
          kind: "storey",
        });
      }
    });
    const ground = y;

    let outside: OutsideGroup | undefined;
    let groundTo = x0 + width + EAVES;
    let right = x0 + width + EAVES + beyond;

    if (beside) {
      // On the ground beside the house, like a garden: its areas in rows of
      // `columns`, the head over them, all of it no higher than the wall. A
      // row is as tall as its tallest area.
      const columnX = x0 + width + COLUMN_GAP;
      const tileHeightOf = (area: DrawnArea) =>
        Math.max(84, sizes.tile(area, columnWidth, sayOf(area)));
      const rowsOf = (areas: readonly DrawnArea[]) =>
        Array.from({ length: Math.ceil(areas.length / columns) }, (_, index) =>
          areas.slice(index * columns, (index + 1) * columns),
        );
      const rowHeight = (row: readonly DrawnArea[]) =>
        Math.max(...row.map(tileHeightOf));
      const partHeight = (part: (typeof outsideParts)[number]) =>
        captionHeight(part) +
        (part.areas.length > 0
          ? rowsOf(part.areas).reduce(
              (sum, row, index) =>
                sum + (index > 0 ? rowGap : 0) + rowHeight(row),
              0,
            )
          : EMPTY_HEIGHT);
      const columnHeight = outsideParts.reduce(
        (sum, part, index) =>
          sum + (index > 0 ? PART_GAP : 0) + partHeight(part),
        0,
      );
      const headHeight = outsideHead(outsideWidth);
      const columnTop = ground - STOREY_GAP - columnHeight;
      const headTop = columnTop - headHeight - PART_GAP;
      if (headTop < eaves) {
        return undefined;
      }

      let at = columnTop;
      const parts = outsideParts.map((part) => {
        const nameHeight = captionHeight(part);
        const caption =
          nameHeight > 0
            ? { x: columnX, y: at, width: outsideWidth, height: nameHeight }
            : undefined;
        at += nameHeight;
        let empty: Box | undefined;
        if (part.areas.length === 0) {
          empty = {
            x: columnX,
            y: at,
            width: outsideWidth,
            height: EMPTY_HEIGHT,
          };
          at += EMPTY_HEIGHT;
        }
        const placed = rowsOf(part.areas);
        placed.forEach((row, index) => {
          const height = rowHeight(row);
          row.forEach((area, column) => {
            tiles.push({
              area,
              x: columnX + column * (columnWidth + GAP),
              y: at,
              width: columnWidth,
              height,
              outside: true,
              say: sayOf(area),
            });
          });
          at += height + (index < placed.length - 1 ? rowGap : 0);
        });
        at += PART_GAP;
        return {
          floor: part.floor,
          caption,
          areas: part.areas.map((area) => area.id),
          empty,
        };
      });
      outside = {
        head: {
          x: columnX,
          y: headTop,
          width: outsideWidth,
          height: headHeight,
        },
        beside: true,
        parts,
      };
      groundTo = columnX + outsideWidth + EAVES;
      right = groundTo + beyond;
    }

    lines.push(
      {
        d: `M${x0 - EAVES} ${eaves + 8}L${x0 + width / 2} ${APEX}L${x0 + width + EAVES} ${eaves + 8}`,
        kind: "roof",
      },
      { d: `M${x0} ${eaves}V${ground}H${x0 + width}V${eaves}`, kind: "wall" },
      { d: `M${x0 - EAVES} ${ground}H${groundTo}`, kind: "ground" },
    );

    // Under the house, in this order: what is outside when it is not
    // beside it, the areas on no floor, then No room yet, in one row as far
    // as it goes.
    let bottom = ground;
    let top = ground + UNDER_GAP;
    if (!beside && outsideParts.length > 0) {
      const headHeight = outsideHead(inner);
      const head = {
        x: x0 + WALL_PADDING,
        y: top,
        width: inner,
        height: headHeight,
      };
      top += headHeight + PART_GAP;
      const parts = outsideParts.map((part, index) => {
        const nameHeight = captionHeight(part);
        const caption =
          nameHeight > 0
            ? {
                x: x0 + WALL_PADDING,
                y: top,
                width: inner,
                height: nameHeight,
              }
            : undefined;
        top += nameHeight;
        let empty: Box | undefined;
        if (part.areas.length === 0) {
          empty = {
            x: x0 + WALL_PADDING,
            y: top,
            width: inner,
            height: EMPTY_HEIGHT,
          };
          top += EMPTY_HEIGHT;
        } else {
          top += place(tiles, outsideRows[index]!, x0 + WALL_PADDING, top, {
            minHeight: 84,
            outside: true,
          });
        }
        top += PART_GAP;
        return {
          floor: part.floor,
          caption,
          areas: part.areas.map((area) => area.id),
          empty,
        };
      });
      outside = { head, beside: false, parts };
      bottom = top - PART_GAP;
      top = bottom + UNDER_GAP;
    }

    let looseHead: Layout["looseHead"];
    let corner: Layout["corner"];
    if (loose.length > 0 || home.noRoom.length > 0) {
      if (loose.length > 0) {
        const headHeight = outsideHead(inner);
        looseHead = {
          x: x0 + WALL_PADDING,
          y: top,
          width: inner,
          height: headHeight,
          beside: true,
        };
        top += headHeight + 8;
      }
      const height = place(tiles, looseRows, x0 + WALL_PADDING, top, {
        minHeight: 84,
        outside: true,
      });
      bottom = top + height;

      if (home.noRoom.length > 0) {
        const last = looseRows[looseRows.length - 1];
        // Beside them, a row's gap on: the lines out of it run in there.
        const lastEnd = last ? rowWidth(last) + Math.max(GAP, rowGap) : 0;
        const besideLast =
          last !== undefined && lastEnd + COLUMN_WIDTH <= inner;
        const cornerTop = besideLast
          ? top + height - (tiles[tiles.length - 1]?.height ?? 0)
          : loose.length > 0
            ? // Under them, as a row under a row: lines run in the gap.
              bottom + rowGap
            : top;
        corner = {
          x: x0 + WALL_PADDING + (besideLast ? lastEnd : 0),
          y: cornerTop,
          width: COLUMN_WIDTH,
          height: sizes.corner(home.noRoom.length),
        };
        bottom = Math.max(bottom, corner.y + corner.height);
      }
    }

    return {
      shape: "house",
      width: right,
      height: bottom + AIR_UNDER,
      tiles,
      rails,
      lines,
      ghost: {
        x: x0 + width / 2 - GHOST_SIZE / 2,
        y: APEX - GHOST_SIZE + 6,
        size: GHOST_SIZE,
      },
      corner,
      looseHead,
      noFloors: undefined,
      emptyFloors,
      ...(apart ? { nothingInside, outside } : {}),
    };
  };

  // Beside the house on a wide screen, when it fits: one area wide, or two
  // when one under the other is taller than the wall. Two wide squeezes the
  // house: it only wins when the picture is no taller than with everything
  // outside under the house. On a phone, or when neither fits, under it:
  // never further right than the frame.
  const besideFirst =
    apart && !compact && !options.outsideUnder && outsideParts.length > 0;
  if (!besideFirst) {
    return draw(false)!;
  }

  const oneWide = draw(true);
  if (oneWide) {
    return oneWide;
  }

  const under = draw(false)!;
  const twoWide = draw(true, 2);
  return twoWide && twoWide.height <= under.height ? twoWide : under;
};
