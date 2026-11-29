/**
 * What the timer adjust feature offers, and when Home Assistant's
 * `timer.change` would take it.
 *
 * An adjustment is written the way Home Assistant writes a duration,
 * `HH:MM:SS`, with a `-` in front to take time off: `-00:01:00`. It goes to
 * `timer.change` as it is, so what somebody puts in YAML is exactly what the
 * action gets.
 */
import type { HassEntity } from "@spook/shared/hass";

/** What the editor offers to pick from. */
export const ADJUSTMENT_CHOICES = [
  "-00:10:00",
  "-00:05:00",
  "-00:01:00",
  "00:01:00",
  "00:05:00",
  "00:10:00",
  "00:15:00",
  "00:30:00",
] as const;

/** What a new feature starts with. */
export const DEFAULT_ADJUSTMENTS = ["-00:01:00", "00:01:00", "00:05:00"];

export interface Adjustment {
  /** As it goes to `timer.change`. */
  duration: string;
  /** Negative takes time off. */
  seconds: number;
}

/**
 * Why `timer.change` would not take an adjustment right now.
 *
 * - `not_running`: the timer is paused or idle. Home Assistant only changes
 *   a running one.
 * - `too_little_left`: taking this off would leave nothing. Home Assistant
 *   either refuses it, or finishes the timer on the spot, which fires
 *   `timer.finished` for every automation that waits on it. "Take off a
 *   minute" is not "finish now": core's own feature has a button for that.
 * - `beyond_duration`: Home Assistant before 2026.12 does not let a timer
 *   run longer than it was started for.
 */
export type Refusal =
  "unavailable" | "not_running" | "too_little_left" | "beyond_duration";

/**
 * The length of a duration in seconds, as Home Assistant writes one:
 * `H:MM:SS`, hours past 24 included. Undefined for anything else.
 */
export const durationToSeconds = (duration: unknown): number | undefined => {
  if (typeof duration !== "string") {
    return undefined;
  }

  const match = /^([+-])?(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(duration.trim());
  if (!match) {
    return undefined;
  }

  const [, sign, hours, minutes, seconds = "0"] = match;
  const total = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
  return sign === "-" ? -total : total;
};

/**
 * The adjustments of a configuration that can be used: most taken off
 * first, most added last, each once. Without any, the defaults.
 */
export const usableAdjustments = (durations: unknown): Adjustment[] => {
  const list = Array.isArray(durations) ? durations : DEFAULT_ADJUSTMENTS;

  const bySeconds = new Map<number, string>();
  for (const duration of list) {
    const seconds = durationToSeconds(duration);
    // Nothing at all is not an adjustment.
    if (seconds && !bySeconds.has(seconds)) {
      bySeconds.set(seconds, (duration as string).trim());
    }
  }

  return [...bySeconds.entries()]
    .sort(([a], [b]) => a - b)
    .map(([seconds, duration]) => ({ duration, seconds }));
};

/**
 * Whether this Home Assistant lets `timer.change` run a timer past what it
 * was started for. It does since 2026.12. A version it does not say is
 * taken as new: a refused press shows Home Assistant's own message anyway.
 */
export const extendsBeyondDuration = (version: string | undefined): boolean => {
  const match = version ? /^(\d+)\.(\d+)/.exec(version) : null;
  if (!match) {
    return true;
  }

  const [, year, month] = match.map(Number);
  return year > 2026 || (year === 2026 && month >= 12);
};

/**
 * The seconds a timer has left, the way Home Assistant's own frontend works
 * it out, so the buttons agree with the countdown on the tile. Running, from
 * `finishes_at` and the browser's clock: a browser that is off by a minute
 * shows the countdown off by a minute too, and the buttons follow it.
 */
export const timeRemaining = (
  stateObj: HassEntity,
  now: number,
): number | undefined => {
  if (stateObj.state === "active") {
    const finishes = Date.parse(String(stateObj.attributes.finishes_at));
    return Number.isNaN(finishes)
      ? undefined
      : Math.max((finishes - now) / 1000, 0);
  }

  return durationToSeconds(stateObj.attributes.remaining);
};

/**
 * The time left at which a button changes between on and off, while the
 * timer runs. Nothing for a button that stays as it is until the timer
 * stops.
 */
const turnsAt = (
  adjustment: Adjustment,
  stateObj: HassEntity,
  longerAllowed: boolean,
): number | undefined => {
  if (adjustment.seconds < 0) {
    // Off from the moment there is this much left, or less.
    return -adjustment.seconds;
  }
  if (longerAllowed) {
    return undefined;
  }

  // On from the moment there is room for it under the duration.
  const duration = durationToSeconds(stateObj.attributes.duration);
  return duration === undefined ? undefined : duration - adjustment.seconds;
};

/**
 * Why `timer.change` would not take this adjustment now, or nothing when it
 * would. The same checks as Home Assistant, plus the one that keeps "take
 * off" from finishing the timer.
 *
 * `takenOffAlready` is time on its way off: sent to Home Assistant, not in
 * the state yet. Two quick presses of "-1 min" with two minutes left both
 * read the same state, and the second would finish the timer.
 */
export const refusalOf = (
  stateObj: HassEntity,
  adjustment: Adjustment,
  now: number,
  version: string | undefined,
  takenOffAlready = 0,
): Refusal | undefined => {
  if (stateObj.state === "unavailable") {
    return "unavailable";
  }
  if (stateObj.state !== "active") {
    return "not_running";
  }

  const left = timeRemaining(stateObj, now);
  if (left === undefined) {
    return undefined;
  }

  const longerAllowed = extendsBeyondDuration(version);
  const threshold = turnsAt(adjustment, stateObj, longerAllowed);
  if (threshold === undefined) {
    return undefined;
  }

  if (adjustment.seconds < 0) {
    return left - takenOffAlready <= threshold ? "too_little_left" : undefined;
  }
  return left > threshold ? "beyond_duration" : undefined;
};

/**
 * How many milliseconds from now the first button changes between on and
 * off, or nothing when none will while the timer runs. The feature looks
 * again then, and not every second: nothing else on it moves.
 */
export const nextTurn = (
  stateObj: HassEntity,
  adjustments: Adjustment[],
  now: number,
  version: string | undefined,
  takenOffAlready = 0,
): number | undefined => {
  if (stateObj.state !== "active") {
    return undefined;
  }

  const finishes = Date.parse(String(stateObj.attributes.finishes_at));
  if (Number.isNaN(finishes)) {
    return undefined;
  }

  const longerAllowed = extendsBeyondDuration(version);
  const waits = adjustments
    .map((adjustment) => {
      const threshold = turnsAt(adjustment, stateObj, longerAllowed);
      // Taking off turns off earlier by what is on its way off already,
      // the same as `refusalOf` judges it.
      return threshold !== undefined && adjustment.seconds < 0
        ? threshold + takenOffAlready
        : threshold;
    })
    .filter((threshold): threshold is number => threshold !== undefined)
    .map((threshold) => finishes - threshold * 1000 - now)
    .filter((wait) => wait > 0);

  return waits.length ? Math.min(...waits) : undefined;
};

const SECONDS_PER = { hour: 3600, minute: 60, second: 1 } as const;

type Unit = keyof typeof SECONDS_PER;

/** The biggest unit a number of seconds is a whole number of. */
const unitOf = (seconds: number): Unit =>
  (Object.keys(SECONDS_PER) as Unit[]).find(
    (unit) => seconds % SECONDS_PER[unit] === 0,
  ) ?? "second";

/**
 * An adjustment the way the language of the frontend says it, like "+5m",
 * "+5 min" or "+5 minutes", or without the sign for a sentence around it.
 * The browser knows how every language says it, so these are not strings
 * anybody has to translate.
 */
export const formatAdjustment = (
  language: string,
  seconds: number,
  unitDisplay: "narrow" | "short" | "long",
  signed = true,
): string => {
  const size = Math.abs(seconds);
  const unit = unitOf(size);
  const value = (signed ? seconds : size) / SECONDS_PER[unit];

  try {
    return new Intl.NumberFormat(language, {
      style: "unit",
      unit,
      unitDisplay,
      signDisplay: signed ? "always" : "auto",
    }).format(value);
  } catch {
    // A language the browser does not know, or a browser from before units.
    const sign = signed ? (seconds < 0 ? "-" : "+") : "";
    return `${sign}${size}s`;
  }
};
