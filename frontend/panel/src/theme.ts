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
    const dark = hass.value.themes.darkMode;
    const root = document.documentElement;
    root.classList.toggle("dark", dark);
    root.style.colorScheme = dark ? "dark" : "light";
  });
