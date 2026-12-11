/**
 * What each of Spook's themes is: the section of the gallery it is in, the
 * modes it has, the colour it reads as, its page, and the colours of its
 * swatch.
 *
 * Written by hand in `shared/data/themes.json`, outside `content/`, so the
 * translation pipeline leaves it alone: these are keys, not words. The
 * words for them are in the locale files. `tests/themes/test_themes.py`
 * checks the file against the themes Spook ships and the gallery.
 */
import data from "../../shared/data/themes.json";

export type ThemeKind =
  | "spook-and-accessibility"
  | "classic-palettes"
  | "neon-retro-and-calm"
  | "holidays-and-celebrations";

export type ThemeMode = "light-and-dark" | "dark";

export type ThemeColour =
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "blue"
  | "purple"
  | "pink"
  | "neutral"
  | "rainbow";

/** The two colours a theme is recognised by, in one of its modes. */
export interface ThemeSwatch {
  primary: string;
  // The page behind the cards: `primary-background-color`.
  background: string;
}

export interface ThemeFacets {
  // The theme by its name in Home Assistant, like "Nord 👻".
  theme: string;
  // Its shots by their name in the screenshot tool, without `-dashboard`.
  shot: string;
  kind: ThemeKind;
  modes: ("light" | "dark")[];
  colour: ThemeColour;
  // The page about the theme, where its card in the gallery links to.
  page: string;
  // Only the modes it has: a theme without a light mode has no light one.
  swatches: Partial<Record<"light" | "dark", ThemeSwatch>>;
}

// The kinds are the anchors of the headings of the gallery, in their order.
export const THEME_KINDS = data.kinds as ThemeKind[];
export const THEME_MODES = data.modes as ThemeMode[];
export const THEME_COLOURS = data.colours as ThemeColour[];
export const THEMES = data.themes as ThemeFacets[];

/** One choice per axis, or all of them. */
export interface ThemeFilter {
  kind: ThemeKind | "all";
  mode: ThemeMode | "all";
  colour: ThemeColour | "all";
}

export const NO_THEME_FILTER: ThemeFilter = {
  kind: "all",
  mode: "all",
  colour: "all",
};

/** Light and dark, or only dark: a theme without a light mode. */
export function themeMode(theme: ThemeFacets): ThemeMode {
  return theme.modes.includes("light") ? "light-and-dark" : "dark";
}

/** The theme a card in the gallery shows, by the name of its shot. */
export function themeOfCard(name: string): ThemeFacets | undefined {
  return THEMES.find((theme) => `${theme.shot}-dashboard` === name);
}

export function themeMatches(theme: ThemeFacets, filter: ThemeFilter): boolean {
  return (
    (filter.kind === "all" || theme.kind === filter.kind) &&
    (filter.mode === "all" || themeMode(theme) === filter.mode) &&
    (filter.colour === "all" || theme.colour === filter.colour)
  );
}

/** A theme by the name of its shot, like `theme-nord`. */
export function themeOfShot(shot: string): ThemeFacets | undefined {
  return THEMES.find((theme) => theme.shot === shot);
}

/**
 * The swatch of a theme in a mode. A theme without a light mode is dark in
 * Home Assistant in light mode too, so it is dark here as well.
 */
export function themeSwatch(
  theme: ThemeFacets,
  mode: "light" | "dark",
): ThemeSwatch {
  return (theme.swatches[mode] ?? theme.swatches.dark)!;
}
