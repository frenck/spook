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
