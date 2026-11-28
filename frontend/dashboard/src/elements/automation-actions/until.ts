/**
 * When a held automation goes back, written the way the person looking
 * wants times written: their language, their 12 or 24 hours, their time
 * zone. The same choices Home Assistant's own times follow, read the same
 * way (`src/common/datetime/` in the frontend).
 */
import type { HomeAssistant } from "@spook/shared/hass";

type Locale = HomeAssistant["locale"];

// The time zone of the browser. Home Assistant falls back to its own when a
// browser cannot say, and so does this.
const browserTimeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

const timeZoneOf = (hass: HomeAssistant): string =>
  (hass.locale.time_zone === "local" && browserTimeZone()) ||
  hass.config.time_zone;

/**
 * Whether times are written with AM and PM. A language or the system decides
 * unless the person picked 12 or 24 hours. Asked the way Home Assistant asks
 * it (`use_am_pm.ts`): how does 22:00 come out?
 */
const usesAmPm = (locale: Locale): boolean => {
  if (locale.time_format === "12") {
    return true;
  }
  if (locale.time_format === "24") {
    return false;
  }

  const language =
    locale.time_format === "language" ? locale.language : undefined;
  return new Date("January 1, 2023 22:00:00")
    .toLocaleString(language)
    .includes("10");
};

// Asked again on every update of the house, so the formats are kept.
const formats = new Map<string, Intl.DateTimeFormat>();

const format = (
  language: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat => {
  const key = `${language} ${JSON.stringify(options)}`;
  let found = formats.get(key);

  if (!found) {
    found = new Intl.DateTimeFormat(language, options);
    formats.set(key, found);
  }

  return found;
};

/**
 * The time a held automation goes back: `14:30` today, `29 Nov, 14:30` on
 * any other day, with the year when that is not this one either. "Today" is
 * today in the time zone the time is written in.
 */
export const formatUntil = (
  hass: HomeAssistant,
  until: Date,
  now: Date = new Date(),
): string => {
  const { language } = hass.locale;
  const timeZone = timeZoneOf(hass);
  const day = format(language, {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    timeZone,
  });
  const year = format(language, { year: "numeric", timeZone });

  const time: Intl.DateTimeFormatOptions = {
    hour: "numeric",
    minute: "2-digit",
    hourCycle: usesAmPm(hass.locale) ? "h12" : "h23",
    timeZone,
  };

  if (day.format(until) === day.format(now)) {
    return format(language, time).format(until);
  }

  return format(language, {
    ...time,
    month: "short",
    day: "numeric",
    year: year.format(until) === year.format(now) ? undefined : "numeric",
  }).format(until);
};
