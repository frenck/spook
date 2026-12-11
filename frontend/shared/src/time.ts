/**
 * Times, written the way the person looking wants them: how long ago, and
 * their 12 or 24 hours and their time zone. The same choices Home
 * Assistant's own times follow, read the same way (`src/common/datetime/`
 * in the frontend).
 */
import type { HomeAssistant } from "./hass";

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

export const timeZoneOf = (hass: HomeAssistant): string =>
  (hass.locale.time_zone === "local" && browserTimeZone()) ||
  hass.config.time_zone;

/**
 * Whether times are written with AM and PM. A language or the system decides
 * unless the person picked 12 or 24 hours. Asked the way Home Assistant asks
 * it (`use_am_pm.ts`): how does 22:00 come out?
 */
export const usesAmPm = (locale: Locale): boolean => {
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

const DAY = 24 * 60 * 60 * 1000;

/** The calendar day of a moment in a time zone, as a count of days. */
export const dayNumber = (moment: Date, timeZone: string): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(moment);
  const part = (type: string) =>
    Number(parts.find((each) => each.type === type)?.value);
  return Date.UTC(part("year"), part("month") - 1, part("day")) / DAY;
};

/**
 * The options that write a time the person's way: their time zone, and
 * their 12 or 24 hours. Spread into the options of `Intl.DateTimeFormat`.
 */
export const timeOptionsOf = (
  hass: HomeAssistant,
): Pick<Intl.DateTimeFormatOptions, "timeZone" | "hourCycle"> => ({
  timeZone: timeZoneOf(hass),
  hourCycle: usesAmPm(hass.locale) ? "h12" : "h23",
});

/** How long ago something happened, in words, like "3 days ago". */

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 60 * 60],
  ["month", 30 * 24 * 60 * 60],
  ["week", 7 * 24 * 60 * 60],
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
];

/**
 * In the language of the frontend. Under a minute is "now": an issue raised
 * seconds ago is new, and counting the seconds only makes it flicker.
 */
export const timeAgo = (
  date: string,
  language: string,
  now: Date = new Date(),
): string => {
  const format = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
  const seconds = Math.max(
    0,
    (now.getTime() - new Date(date).getTime()) / 1000,
  );

  for (const [unit, length] of UNITS) {
    if (seconds >= length) {
      return format.format(-Math.floor(seconds / length), unit);
    }
  }
  return format.format(0, "second");
};
