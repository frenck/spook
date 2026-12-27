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

/**
 * How bright a computed colour is, from 0 to 1. Undefined for one that is
 * fully see-through, or that cannot be read.
 */
const brightnessOf = (color: string): number | undefined => {
  // A browser hands out most colours as `rgb()`, whatever way the theme wrote
  // them. The newer ones stay what they are, like `oklch(0.2 0.01 250)` and
  // `color(display-p3 0.1 0.1 0.1 / 0.7)`.
  const [, notation, inside] = /^([a-z]+)\((.*)\)$/u.exec(color) ?? [];
  if (!notation || !inside) {
    return undefined;
  }

  const parts = inside.replace(/none/gu, "0").split(/[\s,/]+/u);
  if (notation === "color") {
    // The colour space comes first.
    parts.shift();
  }

  const [first = NaN, second = NaN, third = NaN, alpha = 1] = parts.map(Number);
  if (alpha === 0) {
    return undefined;
  }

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
      return undefined;
  }
};

/** Whether the page Home Assistant draws around the panel has a dark background. */
const isPageDark = (): boolean => {
  // The panel is in an iframe, which the theme's colours do not reach.
  const page = window.parent.document.documentElement;
  const { backgroundColor } = window.parent.getComputedStyle(page);
  // A see-through one, like for a background image, says neither: light.
  return (brightnessOf(backgroundColor) ?? 1) < 0.5;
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
