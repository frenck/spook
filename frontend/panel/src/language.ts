/**
 * The language of the panel's document, the one Home Assistant shows.
 *
 * The panel runs in an iframe with a document of its own, and that one says
 * nothing about its language. A screen reader then guesses, and reads Dutch
 * with an English voice.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { watchEffect, type ShallowRef } from "vue";

export const followLanguage = (hass: ShallowRef<HomeAssistant>): (() => void) =>
  watchEffect(() => {
    document.documentElement.lang = hass.value.language;
  });
