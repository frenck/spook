/**
 * Dark or light, the way Home Assistant shows it right now.
 *
 * Nuxt UI is dark under a `dark` class on the root element. Its own colour
 * mode, which follows the browser, is switched off in vite.config.ts: a
 * person can have Home Assistant dark on a light system, and the panel
 * sits inside Home Assistant.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { watchEffect, type ShallowRef } from "vue";

/** How bright a colour is, from 0 to 1, by what a browser calls it. */
const brightnessOf = (notation: string, channels: number[]): number => {
  const [first = NaN, second = NaN, third = NaN] = channels;
  switch (notation) {
    case "rgb":
    case "rgba":
      return (first * 0.299 + second * 0.587 + third * 0.114) / 255;
    case "color":
      return first * 0.299 + second * 0.587 + third * 0.114;
    // These start with how light the colour is.
    case "oklab":
    case "oklch":
      return first;
    case "lab":
    case "lch":
      return first / 100;
    default:
      return NaN;
  }
};

/** Whether a computed colour is dark, on a white page. */
const isDarkColor = (color: string): boolean => {
  // A browser hands out most colours as `rgb()`, whatever way the theme wrote
  // them. The newer ones stay what they are, like `oklch(0.2 0.01 250)` and
  // `color(display-p3 0.1 0.1 0.1 / 0.7)`.
  const [, notation, inside] = /^([a-z]+)\((.*)\)$/u.exec(color) ?? [];
  if (!notation || !inside) {
    return false;
  }

  const parts = inside.replace(/none/gu, "0").split(/[\s,/]+/u);
  if (notation === "color") {
    // The colour space comes first.
    parts.shift();
  }

  // What is behind a see-through colour is not known, like a background
  // image. It counts as white here, so a colour that is hardly there stays
  // light. One that cannot be read gives NaN, which is never dark.
  const [first, second, third, alpha = 1] = parts.map(Number);
  const brightness = brightnessOf(notation, [first!, second!, third!]);
  return brightness * alpha + (1 - alpha) < 0.5;
};

/** Whether the page Home Assistant draws around the panel has a dark background. */
const isPageDark = (): boolean => {
  // The panel is in an iframe, which the theme's colours do not reach.
  const page = window.parent.document.documentElement;
  return isDarkColor(window.parent.getComputedStyle(page).backgroundColor);
};

/**
 * `hass`, with dark or light the way its theme looks.
 *
 * Home Assistant calls a theme without a `modes` of its own light, also when
 * its colours are dark. The panel has its own colours, so it would be the one
 * light page in a dark Home Assistant. For such a theme, the background that
 * Home Assistant draws says which it is.
 */
export const withShownMode = (hass: HomeAssistant): HomeAssistant => {
  const { themes } = hass;
  const theme = themes?.theme ? themes.themes?.[themes.theme] : undefined;
  if (!theme || theme.modes || themes.darkMode || !isPageDark()) {
    return hass;
  }

  return { ...hass, themes: { ...themes, darkMode: true } };
};

export const followTheme = (hass: ShallowRef<HomeAssistant>): (() => void) =>
  watchEffect(() => {
    // Right after loading, Home Assistant can hand over its themes before
    // it worked out dark or light. Light until it says dark: `toggle` with
    // an undefined force flips the class on every update instead.
    const dark = hass.value.themes?.darkMode === true;
    const root = document.documentElement;
    root.classList.toggle("dark", dark);
    root.style.colorScheme = dark ? "dark" : "light";
  });
