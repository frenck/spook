import assert from "node:assert/strict";
import test from "node:test";

import { advance, dismissed } from "../../src/reviews/eligibility.ts";

const first = new Date(2026, 0, 29, 12);
const at = (days: number, hour = 12) => new Date(2026, 0, 29 + days, hour);

function edits(...days: number[]) {
  let state: unknown;
  for (const day of days) {
    const next = advance(state, at(day));
    assert.ok(next);
    assert.equal(next.eligible, false);
    state = JSON.parse(JSON.stringify(next.state));
  }
  return state;
}

test("count active local calendar days once, even across a month boundary", () => {
  const before = new Date(2026, 0, 31, 23, 59, 59);
  const start = advance(undefined, before)!;
  assert.equal(advance(start.state, before), undefined);
  const next = advance(start.state, new Date(2026, 1, 1))!;
  assert.equal(next.eligible, false);
  assert.equal(advance(next.state, new Date(2026, 1, 1, 23)), undefined);
  assert.equal(advance(next.state, before), undefined);
  assert.deepEqual(next.state, {
    first: before.getTime(),
    latestDay: 20260201,
    days: 2,
  });
});

test("five early days qualify only after seven elapsed days, even on a repeated day", () => {
  const state = edits(0, 1, 2, 3, 4);
  const threshold = first.getTime() + 168 * 60 * 60 * 1000;
  assert.equal(advance(state, new Date(threshold - 1)), undefined);
  assert.deepEqual(advance(state, new Date(threshold)), {
    state: dismissed,
    eligible: true,
  });
  const fifth = advance(edits(0, 1, 2, 3), new Date(threshold - 1))!;
  assert.equal(fifth.eligible, false);
  assert.deepEqual(advance(fifth.state, new Date(threshold)), {
    state: dismissed,
    eligible: true,
  });
});

test("long gaps and backward clock changes do not count as extra editing days", () => {
  const state = edits(0, 3, 10, 40);
  assert.equal(advance(state, at(10)), undefined);
  assert.equal(advance(state, at(40, 20)), undefined);
  const result = advance(state, at(41))!;
  assert.equal(result.eligible, true);
  assert.equal(advance(result.state, at(42)), undefined);
  assert.equal(advance(dismissed, at(1000)), undefined);
});

test("invalid dates and unrecognized stored values cannot enable a prompt", () => {
  assert.equal(advance(undefined, new Date(NaN)), undefined);
  for (const invalid of [
    null,
    true,
    "unknown",
    [],
    {},
    { first: 0, latestDay: 0, days: 10 },
  ])
    assert.equal(advance(invalid, first), undefined);
});
