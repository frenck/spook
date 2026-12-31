/**
 * The language and direction of the panel's document, the ones Home
 * Assistant shows.
 *
 * The panel runs in an iframe with a document of its own, and that one says
 * nothing about its language. A screen reader then guesses, and reads Dutch
 * with an English voice.
 */
import type { HomeAssistant } from "@spook/shared/hass";
import { watchEffect, type ShallowRef } from "vue";

export const directionOf = (hass: HomeAssistant): "ltr" | "rtl" =>
  hass.translationMetadata?.translations[hass.language]?.isRTL ? "rtl" : "ltr";

export const followLanguage = (hass: ShallowRef<HomeAssistant>): (() => void) =>
  watchEffect(() => {
    document.documentElement.lang = hass.value.language;
    document.documentElement.dir = directionOf(hass.value);
  });
