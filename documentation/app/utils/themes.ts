/**
 * What each of Spook's themes is: the section of the gallery it is in, the
 * modes it has and the colour it reads as.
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

export interface ThemeFacets {
  // The theme by its name in Home Assistant, like "Nord 👻".
  theme: string;
  // Its shots by their name in the screenshot tool, without `-dashboard`.
  shot: string;
  kind: ThemeKind;
  modes: ("light" | "dark")[];
  colour: ThemeColour;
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
