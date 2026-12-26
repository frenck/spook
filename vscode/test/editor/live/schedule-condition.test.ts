import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import {
  scheduleCondition,
  scheduleRule,
} from "../../../src/editor/live/schedule-condition.ts";

function config(text: string) {
  const { contents } = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
  });
  assert.ok(isMap(contents));
  return scheduleCondition(contents);
}

test("time conditions use the current weekday even across midnight", () => {
  const parsed = config(`condition: time
alias: Night
enabled: true
after: "21:30"
before: 07:30:00
weekday: [mon, fri]`);
  assert.deepEqual(parsed, {
    condition: "time",
    after: "21:30",
    before: "07:30:00",
    weekday: ["mon", "fri"],
  });
  assert.equal(
    scheduleRule(parsed),
    "Today must be Monday or Friday. Local time must be at or after 21:30 or before 07:30:00.",
  );
  assert.equal(
    scheduleRule(config("condition: time\nweekday: sun")),
    "Today must be Sunday.",
  );
  assert.equal(
    scheduleRule(config("condition: time\nafter: 8:00\nbefore: 12:00")),
    "Local time must be at or after 8:00 and before 12:00.",
  );
});

test("sun conditions distinguish daylight bounds and strict overnight alternatives", () => {
  const parsed = config(`condition: sun
after: sunset
after_offset: -00:30:00
before: sunrise
before_offset: 3600`);
  assert.deepEqual(parsed, {
    condition: "sun",
    after: "sunset",
    after_offset: "-00:30:00",
    before: "sunrise",
    before_offset: 3600,
  });
  assert.equal(
    scheduleRule(parsed),
    "Local time must be after sunset minus 30 minutes or before sunrise plus 1 hour.",
  );
  assert.equal(
    scheduleRule(config("condition: sun\nafter: sunrise\nbefore: sunset")),
    "Local time must be at or after sunrise and at or before sunset.",
  );
});

test("skip ambiguous, malformed, disabled and dynamic schedules", () => {
  for (const text of [
    "time",
    "time\nweekday: []",
    "time\nweekday: [mon, monday]",
    "time\nweekday: !include days.yaml",
    "time\nweekday: [!secret day]",
    "time\nafter: 1200",
    "time\nafter: '24:00'",
    "time\nbefore: '07:60'",
    "time\nafter: &start 08:00",
    "time\nafter: *start",
    "time\nafter: '{{ now() }}'",
    "time\nbefore: input_datetime.wake",
    "time\nweekday: mon\nweekday: tue",
    "time\nweekday: sun\nenabled: false",
    "sun\nbefore: dawn",
    "sun\nafter: sunrise\nweekday: mon",
    "sun\nafter: sunset\nbefore_offset: 120",
    "sun\nafter: sunset\nafter_offset: false",
    "sun\nafter: sunset\nafter_offset: !secret delay",
    "sun\nafter: sunset\nafter_offset: '-00:60'",
    "sun\nafter: sunset\nafter_offset: -1:70",
  ])
    assert.equal(config("condition: " + text), undefined, text);
  assert.equal(
    scheduleRule({ condition: "time", after: "{{ now() }}" }),
    undefined,
  );
  assert.equal(
    scheduleRule({ condition: "sun", after: "sunset", extra: true }),
    undefined,
  );
});
