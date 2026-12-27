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

/** The colour of a page's background, of 255 each, and how solid it is. */
const readColor = (
  color: string,
): { channels: number[]; alpha: number } | undefined => {
  // A browser hands out `rgb()` or `rgba()`, or `color(srgb ...)` for one the
  // theme mixed, whatever way the theme wrote it.
  const mixed = color.startsWith("color(srgb ");
  if (!mixed && !color.startsWith("rgb")) {
    return undefined;
  }

  const numbers = (color.match(/\d*\.?\d+(?:e-?\d+)?/gu) ?? []).map(Number);
  if (numbers.length < 3) {
    return undefined;
  }

  return {
    channels: numbers.slice(0, 3).map((each) => (mixed ? each * 255 : each)),
    alpha: numbers[3] ?? 1,
  };
};

/** Whether the page Home Assistant draws around the panel has a dark background. */
const isPageDark = (): boolean => {
  // The panel is in an iframe, which the theme's colours do not reach.
  const page = window.parent.document.documentElement;
  const color = readColor(window.parent.getComputedStyle(page).backgroundColor);
  // One with nothing in it, like for a background image, says neither.
  if (!color || color.alpha === 0) {
    return false;
  }

  const [red = 0, green = 0, blue = 0] = color.channels;
  return red * 0.299 + green * 0.587 + blue * 0.114 < 128;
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
