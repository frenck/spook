import assert from "node:assert/strict";
import test from "node:test";

import {
  homeClockNotice,
  homeFormat,
  homeMoment,
  otherClock,
  typedMoment,
} from "../../src/editor/home-time.ts";

const winter = Date.parse("2026-01-15T23:30:00Z");
const here = new Intl.DateTimeFormat().resolvedOptions().timeZone;

test("a moment is on the clock and the day of the home", () => {
  const auckland = { timeZone: "Pacific/Auckland" };
  // Half past twelve in the afternoon there, on a day that London has not seen.
  assert.match(homeMoment(auckland, winter, winter), /^12:30\sPM$/);
  assert.match(homeMoment(auckland, winter, winter - 86_400_000), /Jan 16/);
  assert.equal(
    homeFormat(auckland, { dateStyle: "short" }).format(winter),
    "1/16/26",
  );
});

test("a home that did not say where it is gets the clock of this computer", () => {
  assert.equal(
    homeMoment({}, winter, winter),
    homeMoment({ timeZone: here }, winter, winter),
  );
  assert.equal(otherClock({}, winter), false);
  assert.equal(homeClockNotice({}, winter), undefined);
});

test("only another clock gets a sentence, another name for the same does not", () => {
  assert.equal(otherClock({ timeZone: here }, winter), false);
  assert.equal(
    homeClockNotice({ timeZone: "Pacific/Chatham" }, winter),
    "Times are those of your home, Pacific/Chatham.",
  );
});

// 01:14 on December 21 in Amsterdam, and still December 20 in New York.
const now = Date.parse("2026-12-21T00:14:30Z");
const amsterdam = { timeZone: "Europe/Amsterdam" };
const newYork = { timeZone: "America/New_York" };

test("a typed time is one of the home that has been", () => {
  const typed = (value: string, home = amsterdam) =>
    typedMoment(home, value, now);
  assert.equal(typed("1:14"), "2026-12-21T01:14:59.999");
  assert.equal(
    typed("23:14"),
    "2026-12-20T23:14:59.999",
    "not there yet today",
  );
  assert.equal(typed("19:00", newYork), "2026-12-20T19:00:59.999");
  assert.equal(typed("19:15", newYork), "2026-12-19T19:15:59.999");
  assert.equal(typed(" 2026-12-01 08:05 "), "2026-12-01T08:05:59.999");
  assert.equal(typed("2026-12-01T08:05"), "2026-12-01T08:05:59.999");
});

test("what is no time, or is still to come, is not asked", () => {
  for (const typed of [
    "",
    "yesterday",
    "24:00",
    "12:60",
    "2026-02-30 10:00",
    "2026-13-01 10:00",
    "2026-12-21 01:15",
    "2027-01-01 00:00",
  ])
    assert.equal(typedMoment(amsterdam, typed, now), undefined, typed);
});
