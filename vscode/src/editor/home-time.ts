import type { Remote } from "../connection/session.ts";
import { locale, momentText, t } from "../i18n.ts";

// What happened in a home happened at the time of that home, also when you read
// about it in another time zone. A home that did not say where it is gets the
// clock of this computer.
export type HomeClock = Pick<Remote, "timeZone">;

export function homeMoment(
  { timeZone }: HomeClock,
  at: number,
  now = Date.now(),
) {
  return momentText(at, now, timeZone);
}

export function homeFormat(
  { timeZone }: HomeClock,
  options: Intl.DateTimeFormatOptions,
) {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone });
}

function clockAt(at: number, timeZone?: string) {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "short",
    timeStyle: "medium",
    timeZone,
  }).format(at);
}

// Two names can stand for the same time. Summer time does not start everywhere
// on the same day, so look at both halves of the year as well.
export function otherClock({ timeZone }: HomeClock, now = Date.now()) {
  if (!timeZone) return false;
  const year = new Date(now).getUTCFullYear();
  return [now, Date.UTC(year, 0, 1), Date.UTC(year, 6, 1)].some(
    (at) => clockAt(at) !== clockAt(at, timeZone),
  );
}

// Said once in a list, never on every line.
export function homeClockNotice(home: HomeClock, now = Date.now()) {
  if (otherClock(home, now))
    return t("Times are those of your home, {0}.", home.timeZone!);
}

function dayIn(at: number, timeZone?: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(at);
}

// A time somebody typed, as Home Assistant reads it: without a zone it is the
// time of the home. To the end of that minute, so what happened in it counts.
export function typedMoment(
  { timeZone }: HomeClock,
  typed: string,
  now = Date.now(),
) {
  const match =
    /^\s*(?:(\d{4}-\d\d-\d\d)[ T]+)?(\d{1,2}):(\d\d)\s*$/.exec(typed) ?? [];
  const [, date, hour, minute] = match;
  if (!hour || Number(hour) > 23 || Number(minute) > 59) return;
  if (date) {
    const day = new Date(date + "T00:00:00Z");
    // February 30 becomes a day in March, and nobody asked about that one.
    if (!(day.getTime() > 0) || !day.toISOString().startsWith(date)) return;
  }

  const time = hour.padStart(2, "0") + ":" + minute;
  const clock = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(now);
  const today = dayIn(now, timeZone);
  // Only a time that has not been there yet today is one of yesterday.
  const yesterday = new Date(Date.parse(today + "T00:00:00Z") - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const day = date ?? (time > clock ? yesterday : today);
  if (day + time > today + clock) return;
  return `${day}T${time}:59.999`;
}
