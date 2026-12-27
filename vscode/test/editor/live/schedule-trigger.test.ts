import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import {
  scheduleTrigger,
  scheduleTriggerRule,
} from "../../../src/editor/live/schedule-trigger.ts";

function config(text: string) {
  const { contents } = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
  });
  assert.ok(isMap(contents));
  return scheduleTrigger(contents);
}

test("time subscriptions preserve fixed times, timestamp references and weekdays", () => {
  const row = config(`platform: time
alias: Morning
id: 42
enabled: true
at: ["07:30", input_datetime.alarm]
weekday: [mon, fri]`);
  assert.deepEqual(row, {
    trigger: "time",
    at: ["07:30", "input_datetime.alarm"],
    weekday: ["mon", "fri"],
  });
  assert.equal(
    scheduleTriggerRule(row),
    "Fires at 07:30 or the time set by input_datetime.alarm on Mon or Fri.",
  );
  for (const at of ["0:00", "23:59:59", "sensor.next_alarm"]) {
    assert.deepEqual(config(`trigger: time\nat: "${at}"`), {
      trigger: "time",
      at,
    });
  }
});

test("sun subscriptions describe signed offsets", () => {
  for (const [offset, expected] of [
    ["-00:30:00", "Fires 30 minutes before sunset."],
    ["+01:00", "Fires 1 hour after sunset."],
    [15, "Fires 15 seconds after sunset."],
    [0, "Fires at sunset."],
  ]) {
    const row = { trigger: "sun", event: "sunset", offset };
    assert.deepEqual(config(JSON.stringify(row)), row);
    assert.equal(scheduleTriggerRule(row), expected);
  }
  assert.equal(
    scheduleTriggerRule(config("trigger: sun\nevent: sunrise")),
    "Fires at sunrise.",
  );
});

test("time patterns default smaller units to zero and divisors reset each hour", () => {
  const row = config("trigger: time_pattern\nhours: 8");
  assert.deepEqual(row, { trigger: "time_pattern", hours: 8 });
  assert.equal(
    scheduleTriggerRule(row),
    "Fires when the hour is 8, the minute is 0, and the second is 0.",
  );
  for (const [minutes, rule] of [
    ["*", "Fires every minute."],
    ["/15", "Fires every 15 minutes."],
    ["/7", "Fires when the minute is divisible by 7 and the second is 0."],
  ]) {
    assert.equal(
      scheduleTriggerRule(
        config(`trigger: time_pattern\nminutes: "${minutes}"`),
      ),
      rule,
    );
  }
  assert.deepEqual(config("platform: time_pattern\nhours: /2\nseconds: 59"), {
    trigger: "time_pattern",
    hours: "/2",
    seconds: 59,
  });
});

test("skip malformed, indirect, dynamic and high-frequency schedules", () => {
  for (const [trigger, cases] of Object.entries({
    time: [
      "",
      "at: 24:00",
      "at: 01:60",
      "at: []",
      "at: [sensor.time, light.hall]",
      "at: !input alarm",
      "at: '{{ now() }}'",
      "at: &clock 09:00",
      "at: 09:00\nweekday: monday",
      "at: 09:00\nweekday: []",
      "at: 09:00\nenabled: false",
      "at: 09:00\nid: !secret name",
      "at: 09:00\nplatform: time",
      "at: 09:00\nat: 10:00",
    ],
    sun: [
      "",
      "event: noon",
      "event: sunrise\noffset: 00:60",
      "event: sunset\noffset: '{{ offset }}'",
      "event: sunset\noffset: .inf",
      "event: sunset\naction: light.turn_on",
    ],
    time_pattern: [
      "",
      "seconds: '*'",
      "seconds: /5",
      "minutes: /0",
      "minutes: /60",
      "hours: 24",
      "minutes: false",
      "hours: 0.5",
      "minutes: !input delay",
      "minutes: 0\nseconds: '{{ second }}'",
    ],
  })) {
    for (const fields of cases)
      assert.equal(
        config("trigger: " + trigger + "\n" + fields),
        undefined,
        fields,
      );
  }
});
