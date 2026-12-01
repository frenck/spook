/**
 * The times behind Time set: which entities take one, the time they hold,
 * and the action that sets a new one.
 *
 * Two kinds of time live in Home Assistant:
 *
 * - A clock time, without a time zone: a `time` entity, and an
 *   `input_datetime` helper with a time. 07:30 is 07:30, wherever you look
 *   from. Shown and set as it is.
 * - A moment: a `datetime` entity, which Home Assistant keeps in UTC. Shown
 *   and set in the time zone of who is looking, the one their profile picks.
 *   Only the time changes. The date stays the date it is in that zone.
 */
import type { HassEntity } from "@spook/shared/hass";

/** A time on the clock, from 00:00:00 to 23:59:59. */
export interface ClockTime {
  hours: number;
  minutes: number;
  seconds: number;
}

export type TimeKind = "time" | "input_datetime" | "datetime";

/** The action that sets a time, and what it is given. */
export interface TimeCall {
  domain: string;
  service: string;
  data: Record<string, string>;
}

/** What an entity says while it has no time Spook can show. */
const NO_VALUE = new Set(["unknown", "unavailable"]);

/** What kind of time an entity holds, if it holds one Spook can set. */
export const kindOf = (stateObj: HassEntity): TimeKind | undefined => {
  const domain = stateObj.entity_id.split(".", 1)[0];

  if (domain === "time" || domain === "datetime") {
    return domain;
  }

  // A helper with only a date has no time to set. Home Assistant's own Date
  // set feature is the one for that.
  if (domain === "input_datetime" && stateObj.attributes.has_time === true) {
    return domain;
  }

  return undefined;
};

/**
 * Whether the entity needs a date it already holds to set a time. A moment
 * without a date is no moment, so an unknown one has nothing to change.
 */
export const needsDate = (kind: TimeKind): boolean => kind === "datetime";

const inRange = (value: number, max: number): boolean =>
  Number.isInteger(value) && value >= 0 && value <= max;

/** Reads `HH:MM` or `HH:MM:SS`, with or without a fraction of a second. */
export const parseClockTime = (text: string): ClockTime | undefined => {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(text.trim());
  if (!match) {
    return undefined;
  }

  const time = {
    hours: Number(match[1]),
    minutes: Number(match[2]),
    seconds: Number(match[3] ?? 0),
  };
  return inRange(time.hours, 23) &&
    inRange(time.minutes, 59) &&
    inRange(time.seconds, 59)
    ? time
    : undefined;
};

const pad = (value: number): string => String(value).padStart(2, "0");

/** `07:30:00`, the way Home Assistant's actions take a time. */
export const formatClockTime = ({
  hours,
  minutes,
  seconds,
}: ClockTime): string => `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;

export const sameTime = (one: ClockTime, other: ClockTime): boolean =>
  one.hours === other.hours &&
  one.minutes === other.minutes &&
  one.seconds === other.seconds;

/** A date and a time on the clock of one time zone. */
interface ZonedParts extends ClockTime {
  year: number;
  month: number;
  day: number;
}

/** What the clock says at a moment, in a time zone. */
export const zonedParts = (moment: Date, timeZone: string): ZonedParts => {
  // In English with a 23 hour clock, every part comes out as a plain
  // number. Some browsers write midnight as 24 with `hour12: false`.
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(moment);

  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((candidate) => candidate.type === type)?.value);

  return {
    year: part("year"),
    month: part("month"),
    day: part("day"),
    hours: part("hour"),
    minutes: part("minute"),
    seconds: part("second"),
  };
};

/** How far a time zone's clock is ahead of UTC at a moment, in ms. */
const offsetAt = (moment: number, timeZone: string): number => {
  const clock = zonedParts(new Date(moment), timeZone);
  const asUtc = Date.UTC(
    clock.year,
    clock.month - 1,
    clock.day,
    clock.hours,
    clock.minutes,
    clock.seconds,
  );
  return asUtc - Math.floor(moment / 1000) * 1000;
};

/**
 * The moment a time zone's clock shows a date and time. Asked twice: the
 * offset can be another one at the answer than at the first guess, around
 * a change to or from summer time.
 *
 * A time the clock skips, in the hour it jumps forward, comes out an hour
 * off one way or the other, like it does for Home Assistant itself.
 */
export const fromZonedParts = (parts: ZonedParts, timeZone: string): Date => {
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hours,
    parts.minutes,
    parts.seconds,
  );
  const guess = asUtc - offsetAt(asUtc, timeZone);
  return new Date(asUtc - offsetAt(guess, timeZone));
};

/** The moment a `datetime` entity holds, if it holds one. */
export const momentOf = (stateObj: HassEntity): Date | undefined => {
  if (NO_VALUE.has(stateObj.state)) {
    return undefined;
  }
  const moment = new Date(stateObj.state);
  return Number.isNaN(moment.getTime()) ? undefined : moment;
};

/**
 * The time an entity holds, on the clock it is shown on. A `datetime` on
 * the clock of `timeZone`, the rest as they are.
 */
export const currentTime = (
  stateObj: HassEntity,
  timeZone: string,
): ClockTime | undefined => {
  const kind = kindOf(stateObj);
  if (!kind || NO_VALUE.has(stateObj.state)) {
    return undefined;
  }

  if (kind === "datetime") {
    const moment = momentOf(stateObj);
    if (!moment) {
      return undefined;
    }
    const { hours, minutes, seconds } = zonedParts(moment, timeZone);
    return { hours, minutes, seconds };
  }

  // A helper with a date and a time holds `2026-12-01 07:30:00`.
  const clock = stateObj.state.includes(" ")
    ? stateObj.state.split(" ")[1]
    : stateObj.state;
  return parseClockTime(clock);
};

/** The action that gives the entity a new time, keeping its date. */
export const timeCall = (
  stateObj: HassEntity,
  time: ClockTime,
  timeZone: string,
): TimeCall | undefined => {
  const kind = kindOf(stateObj);

  switch (kind) {
    case "time":
      return {
        domain: "time",
        service: "set_value",
        data: { time: formatClockTime(time) },
      };

    case "input_datetime":
      // Given only a time, the helper keeps the date it has.
      return {
        domain: "input_datetime",
        service: "set_datetime",
        data: { time: formatClockTime(time) },
      };

    case "datetime": {
      const moment = momentOf(stateObj);
      if (!moment) {
        return undefined;
      }
      const { year, month, day } = zonedParts(moment, timeZone);
      const changed = fromZonedParts({ year, month, day, ...time }, timeZone);
      return {
        domain: "datetime",
        service: "set_value",
        data: {
          datetime: changed.toISOString().replace(/\.\d{3}Z$/, "Z"),
        },
      };
    }

    default:
      return undefined;
  }
};

/**
 * The short name of a time zone at a moment, in a language, like `CET` or
 * `GMT+1`. What the language has, so it can say either.
 */
export const zoneName = (
  timeZone: string,
  language: string,
  moment: Date = new Date(),
): string => {
  try {
    return (
      new Intl.DateTimeFormat(language, { timeZone, timeZoneName: "short" })
        .formatToParts(moment)
        .find((part) => part.type === "timeZoneName")?.value ?? timeZone
    );
  } catch {
    return timeZone;
  }
};

/**
 * How a language writes AM and PM, and whether it writes them before the
 * hour, like Korean does.
 */
export const dayPeriodsOf = (
  language: string,
): { am: string; pm: string; first: boolean } => {
  const partsAt = (hours: number) => {
    try {
      return new Intl.DateTimeFormat(language, {
        hour: "numeric",
        hourCycle: "h12",
        timeZone: "UTC",
      }).formatToParts(new Date(Date.UTC(2026, 0, 1, hours)));
    } catch {
      return [];
    }
  };
  const period = (parts: Intl.DateTimeFormatPart[], fallback: string) =>
    parts.find((part) => part.type === "dayPeriod")?.value ?? fallback;

  const morning = partsAt(9);
  const types = morning.map((part) => part.type);
  return {
    am: period(morning, "AM"),
    pm: period(partsAt(21), "PM"),
    first:
      types.indexOf("dayPeriod") !== -1 &&
      types.indexOf("dayPeriod") < types.indexOf("hour"),
  };
};
