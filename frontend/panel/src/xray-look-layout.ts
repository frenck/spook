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
 * On a narrow screen the name of a floor goes over its rooms, not beside
 * them: the rooms get all of the width.
 */
import {
  AIR_UNDER,
  COLUMN_WIDTH,
  GAP,
  HOUSE_X,
  minWidth,
  type DrawnArea,
  type DrawnFloor,
  type Home,
  type Layout,
  type Line,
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

  // Without floors, every area is in the house, on one storey with no name.
  const outside = home.floors.length > 0 ? [...home.loose] : [];
  const storeys: { floor: DrawnFloor | undefined; rows: Placed[][] }[] =
    home.floors.length > 0
      ? home.floors.map((floor) => ({
          floor,
          rows: rows(floor.areas, mostInner, wantsALook),
        }))
      : [{ floor: undefined, rows: rows(home.loose, mostInner, wantsALook) }];
  const outsideRows = rows(outside, mostInner, wantsALook);

  // No wider than its widest row: a small home is a small house.
  const widest = Math.max(
    0,
    ...storeys.flatMap((storey) => storey.rows.map(rowWidth)),
    ...outsideRows.map(rowWidth),
    home.noRoom.length > 0 ? COLUMN_WIDTH : 0,
  );
  const inner = Math.min(mostInner, Math.max(widest, 2 * FINE_WIDTH + GAP));
  const width = inner + 2 * WALL_PADDING;

  const tiles: PlacedTile[] = [];
  const rails: Rail[] = [];
  const lines: Line[] = [];
  const emptyFloors: Layout["emptyFloors"] = [];

  /** Rows of rooms from here down. Returns how tall they are. */
  const place = (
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
        place(placed, x0 + WALL_PADDING, y + head, {
          minHeight: 84,
          outside: false,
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

  lines.push(
    {
      d: `M${x0 - EAVES} ${eaves + 8}L${x0 + width / 2} ${APEX}L${x0 + width + EAVES} ${eaves + 8}`,
      kind: "roof",
    },
    { d: `M${x0} ${eaves}V${ground}H${x0 + width}V${eaves}`, kind: "wall" },
    { d: `M${x0 - EAVES} ${ground}H${x0 + width + EAVES}`, kind: "ground" },
  );

  // Under the house: the areas on no floor, then No room yet, in one row
  // as far as it goes.
  let bottom = ground;
  let looseHead: Layout["looseHead"];
  let corner: Layout["corner"];
  if (outside.length > 0 || home.noRoom.length > 0) {
    let top = ground + 24;
    if (outside.length > 0) {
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
    const height = place(outsideRows, x0 + WALL_PADDING, top, {
      minHeight: 84,
      outside: true,
    });
    bottom = top + height;

    if (home.noRoom.length > 0) {
      const last = outsideRows[outsideRows.length - 1];
      // Beside them, a row's gap on: the lines out of it run in there.
      const lastEnd = last ? rowWidth(last) + Math.max(GAP, rowGap) : 0;
      const besideLast = last !== undefined && lastEnd + COLUMN_WIDTH <= inner;
      const cornerTop = besideLast
        ? top + height - (tiles[tiles.length - 1]?.height ?? 0)
        : outside.length > 0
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
    width: x0 + width + EAVES + beyond,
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
  };
};
