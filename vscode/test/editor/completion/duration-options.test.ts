import assert from "node:assert/strict";
import test from "node:test";

import { durationUnits } from "../../../src/editor/completion/duration-options.ts";

test("an empty duration selector offers hours, minutes and seconds", () => {
  assert.deepEqual(durationUnits({ duration: {} }), [
    "hours",
    "minutes",
    "seconds",
  ]);
});

test("enable_day prepends days", () => {
  assert.deepEqual(durationUnits({ duration: { enable_day: true } }), [
    "days",
    "hours",
    "minutes",
    "seconds",
  ]);
});

test("enable_millisecond adds milliseconds", () => {
  assert.deepEqual(durationUnits({ duration: { enable_millisecond: true } }), [
    "hours",
    "minutes",
    "seconds",
    "milliseconds",
  ]);
});

test("enable_second false removes seconds", () => {
  assert.deepEqual(durationUnits({ duration: { enable_second: false } }), [
    "hours",
    "minutes",
  ]);
});

test("every setting together keeps its order", () => {
  assert.deepEqual(
    durationUnits({
      duration: {
        enable_day: true,
        enable_millisecond: true,
        enable_second: false,
      },
    }),
    ["days", "hours", "minutes", "milliseconds"],
  );
});

test("a null duration is the same as empty settings", () => {
  assert.deepEqual(durationUnits({ duration: null }), [
    "hours",
    "minutes",
    "seconds",
  ]);
});

test("malformed and non-duration selectors offer nothing", () => {
  for (const selector of [
    undefined,
    null,
    "duration",
    42,
    [],
    {},
    { duration: "hours" },
    { duration: [] },
    { duration: true },
    { duration: { read_only: true } },
    { duration: { enable_day: "true" } },
    { text: {} },
    { number: { min: 0 } },
    { entity: {} },
  ])
    assert.deepEqual(durationUnits(selector), [], JSON.stringify(selector));
});
