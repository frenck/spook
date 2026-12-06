/**
 * The Icons tab: every icon Home Assistant can draw, in one list, with a
 * search and a filter by set.
 *
 * The lists come from where the icon picker gets them
 * (`home-assistant-icons.ts`), so the tab and the picker know the same
 * icons and find the same ones for a word. Only `my:` comes from Spook
 * itself, with `spook/local_icons/inspect`: it lists them also where
 * nothing draws them on a dashboard, and says which files are no icon.
 */
import type { LocalIcon } from "@spook/shared/websocket/local-icons-list";
import {
  searchIcons,
  type IconDrawing,
  type IconOption,
} from "./home-assistant-icons";

/** The prefix of the icons in `spook/icons/` of the configuration. */
export const LOCAL_PREFIX = "my";

/**
 * The sets that come first, in this order: what Home Assistant has itself,
 * Spook's own, yours. The rest by prefix after those.
 */
const FIRST_SETS = ["mdi", "spook", LOCAL_PREFIX];

/** One icon of the tab. */
export interface BrowsedIcon extends IconOption {
  /** Like `mdi`. */
  prefix: string;
  /** Like `ghost`. */
  name: string;
  /** How to draw it, when the tab has that already: the `my:` icons. */
  drawn?: IconDrawing;
}

/** A set, and how many icons it has. */
export interface IconSetCount {
  prefix: string;
  count: number;
}

const browsed = (option: IconOption, drawn?: IconDrawing): BrowsedIcon => {
  const split = option.icon.indexOf(":");
  return {
    ...option,
    prefix: option.icon.slice(0, split),
    name: option.icon.slice(split + 1),
    ...(drawn ? { drawn } : {}),
  };
};

/**
 * Every icon of the tab: yours first, then the lists of the other sets as
 * the picker has them.
 */
export const browsedIcons = (
  options: readonly IconOption[],
  local: readonly LocalIcon[],
): BrowsedIcon[] => [
  ...local.map(({ name, path, secondaryPath, viewBox }) =>
    browsed(
      { icon: `${LOCAL_PREFIX}:${name}`, keywords: [] },
      { path, viewBox, ...(secondaryPath ? { secondaryPath } : {}) },
    ),
  ),
  ...options.map((option) => browsed(option)),
];

/** The sets of these icons, with their count: the first ones, then by prefix. */
export const iconSetsOf = (icons: readonly BrowsedIcon[]): IconSetCount[] => {
  const counts = new Map<string, number>();
  for (const { prefix } of icons) {
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }

  const rank = (prefix: string) => {
    const first = FIRST_SETS.indexOf(prefix);
    return first === -1 ? FIRST_SETS.length : first;
  };
  return [...counts]
    .map(([prefix, count]) => ({ prefix, count }))
    .sort(
      (a, b) =>
        rank(a.prefix) - rank(b.prefix) || a.prefix.localeCompare(b.prefix),
    );
};

/**
 * The icons to show: of one set, or of all, and matching the search the
 * way the icon picker matches it.
 */
export const filterIcons = (
  icons: BrowsedIcon[],
  { search, set }: { search: string; set?: string },
): BrowsedIcon[] =>
  searchIcons(
    set ? icons.filter((icon) => icon.prefix === set) : icons,
    search,
  );

/** How narrow a tile may get, in pixels: a name of a few words fits. */
export const TILE_WIDTH = 96;

/** The height of a tile, in pixels: the icon, and two lines of its name. */
export const TILE_HEIGHT = 96;

/** The gap between two tiles, in pixels. */
export const TILE_GAP = 8;

/** How many tiles fit next to each other in this width: two at least. */
export const columnsFor = (width: number): number =>
  Math.max(2, Math.floor((width + TILE_GAP) / (TILE_WIDTH + TILE_GAP)));

/**
 * Where the focus goes from a tile on a key, in a grid of this many
 * columns: the arrows, Home and End, Page up and Page down. Undefined for
 * any other key. Never past the first or the last tile.
 */
export const tileAfterKey = (
  key: string,
  index: number,
  { columns, total, page }: { columns: number; total: number; page: number },
): number | undefined => {
  const steps: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -columns,
    ArrowDown: columns,
    PageUp: -columns * page,
    PageDown: columns * page,
  };

  let next: number;
  if (key === "Home") {
    next = 0;
  } else if (key === "End") {
    next = total - 1;
  } else if (key in steps) {
    next = index + steps[key]!;
  } else {
    return undefined;
  }

  // Up from the first row and down from the last stay put, like a column
  // that ends. A page or a step sideways goes as far as there is.
  const vertical = key === "ArrowUp" || key === "ArrowDown";
  if (vertical && (next < 0 || next >= total)) {
    return index;
  }
  return Math.min(Math.max(next, 0), total - 1);
};
