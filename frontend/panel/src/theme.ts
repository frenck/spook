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
