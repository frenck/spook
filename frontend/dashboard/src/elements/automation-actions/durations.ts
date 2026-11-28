/**
 * The stretches of time the automation actions feature offers, and how they
 * read on a button.
 *
 * A duration is written the way Home Assistant writes one, `HH:MM:SS`, and
 * goes to the action as it is. So what somebody puts in YAML is exactly what
 * the action gets.
 */

/** What the editor offers to pick from. */
export const DURATION_CHOICES = [
  "00:15:00",
  "00:30:00",
  "01:00:00",
  "02:00:00",
  "04:00:00",
  "08:00:00",
  "12:00:00",
  "24:00:00",
] as const;

/** What a new feature starts with. */
export const DEFAULT_DURATIONS = ["01:00:00", "04:00:00", "24:00:00"];

const SECONDS_PER = { day: 86400, hour: 3600, minute: 60, second: 1 } as const;

type Unit = keyof typeof SECONDS_PER;

/**
 * The length of a duration in seconds. Undefined for what is not a duration,
 * or one of nothing at all: Spook's actions turn those down.
 */
export const toSeconds = (duration: unknown): number | undefined => {
  if (typeof duration !== "string") {
    return undefined;
  }

  const match = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(duration.trim());
  if (!match) {
    return undefined;
  }

  const [, hours, minutes, seconds = "0"] = match;
  const total = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
  return total > 0 ? total : undefined;
};

/**
 * The durations of a configuration that can be used, shortest first, each
 * once. Without any, the defaults.
 */
export const usableDurations = (durations: unknown): string[] => {
  if (!Array.isArray(durations)) {
    return DEFAULT_DURATIONS;
  }

  const bySeconds = new Map<number, string>();
  for (const duration of durations) {
    const seconds = toSeconds(duration);
    if (seconds !== undefined && !bySeconds.has(seconds)) {
      bySeconds.set(seconds, (duration as string).trim());
    }
  }

  return [...bySeconds.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, duration]) => duration);
};

/** The biggest unit a number of seconds is a whole number of. */
const unitOf = (seconds: number): Unit =>
  (Object.keys(SECONDS_PER) as Unit[]).find(
    (unit) => seconds % SECONDS_PER[unit] === 0,
  ) ?? "second";

/**
 * A duration the way the language of the frontend says it, like "4h",
 * "4 hr" or "4 hours". The browser knows how every language says it, so
 * these are not strings anybody has to translate.
 */
export const formatDuration = (
  language: string,
  duration: string,
  unitDisplay: "narrow" | "short" | "long",
): string => {
  const seconds = toSeconds(duration) ?? 0;
  const unit = unitOf(seconds);
  const value = seconds / SECONDS_PER[unit];

  try {
    return new Intl.NumberFormat(language, {
      style: "unit",
      unit,
      unitDisplay,
    }).format(value);
  } catch {
    // A language the browser does not know, or a browser from before units.
    return duration;
  }
};
