import assert from "node:assert/strict";
import test from "node:test";

import {
  activityText,
  activityWord,
  lastRunText,
  runsReported,
} from "../../../src/editor/workspace/activity.ts";
import { useDutch } from "../../dutch.ts";

const now = Date.parse("2025-06-01T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const says = (activity: Parameters<typeof activityText>[2], away = false) =>
  activityText({}, "automation", { state: "on", ...activity }, away, now);

test("a row says what is going on first, and when it last ran otherwise", () => {
  assert.equal(says({ state: "off", busy: true, ran: ago(12) }), "Off");
  assert.equal(says({ busy: true, ran: ago(12) }), "Running");
  assert.equal(says({ state: "unavailable", ran: ago(1) }), "Unavailable");
  assert.equal(says({ busy: false, ran: ago(12) }), "12 min. ago");
  assert.equal(says({ ran: ago(0.5) }), "Just now");
  assert.equal(says({ ran: ago(3 * 60 + 59) }), "3 hr. ago");
  assert.equal(says({ ran: ago(26 * 60) }), "1 day ago");
  assert.equal(says({ ran: null }), "Never ran");

  // A script is on while it runs, and off is just how it waits.
  assert.equal(activityWord("script", { state: "on" }), "Running");
  assert.equal(activityWord("script", { state: "off" }), undefined);
});

test("a row stays quiet about what the home did not say", () => {
  assert.equal(says({}), undefined);
  assert.equal(says({ ran: "someday" }), undefined);
  assert.equal(says({ state: "unknown", busy: true }), undefined);
  // The clock of the home may be a little ahead, but not a day.
  assert.equal(says({ ran: ago(-2) }), "Just now");
  assert.equal(says({ ran: ago(-24 * 60) }), undefined);
});

test("a home that is away only has a past", () => {
  assert.equal(says({ state: "off" }, true), "Was Off");
  assert.equal(says({ busy: true }, true), "Was Running");
  assert.match(says({ ran: ago(12) }, true)!, /^Ran \d/);
  assert.equal(says({ ran: null }, true), undefined);
  assert.match(lastRunText({}, { ran: ago(12) }, false, now)!, /^Last ran: \d/);
});

test("only the attributes that are there count", () => {
  assert.deepEqual(runsReported({ current: 2, last_triggered: null }), {
    busy: true,
    ran: null,
  });
  assert.deepEqual(runsReported({ friendly_name: "Hall" }), {});
  assert.deepEqual(runsReported(undefined), {});
});

test("how long ago something ran follows the language", (context) => {
  useDutch(context);
  assert.equal(says({ ran: ago(12) }), "12 min. geleden");
});

test("when something last ran is on the clock of the home", () => {
  const home = { timeZone: "Pacific/Auckland" };
  // Noon in London, and midnight over there.
  assert.match(
    lastRunText(home, { ran: ago(0) }, false, now)!,
    /^Last ran: 12:00\sAM$/,
  );
});
