/**
 * What the batteries card and badge both say about a battery.
 */
import type { HomeAssistant } from "@spook/shared/hass";

/**
 * A level the way the language writes a percentage: "12%" in English,
 * "12 %" in Dutch and German.
 */
export const batteryLevel = (hass: HomeAssistant, level: number): string =>
  new Intl.NumberFormat(hass.locale.language, {
    style: "percent",
    maximumFractionDigits: 0,
  }).format(level / 100);

/** Refuses a threshold that is not a percentage, the way `setConfig` refuses. */
export const checkThreshold = (threshold: unknown): void => {
  if (
    threshold !== undefined &&
    !(typeof threshold === "number" && threshold > 0 && threshold <= 100)
  ) {
    throw new Error("threshold is a percentage, above 0 and at most 100");
  }
};
