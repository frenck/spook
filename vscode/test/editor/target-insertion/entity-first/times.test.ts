import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import {
  spokenTime,
  spokenTimes,
} from "../../../../src/editor/target-insertion/entity-first/times.ts";

const read = (query: string, kind: "trigger" | "condition" | "action") => {
  const row = spokenTime(query, kind);
  return row && parse(row.lines.join("\n"));
};
const pattern = (field: object) => ({ trigger: "time_pattern", ...field });
const sun = (field: object) => ({ trigger: "sun", ...field });

for (const [query, expected] of [
  ["22:30", { trigger: "time", at: "22:30:00" }],
  ["at 7:", { trigger: "time", at: "07:00:00" }],
  ["24:00", undefined],
  ["Sunset", sun({ event: "sunset" })],
  ["sunrise + 1h", sun({ event: "sunrise", offset: "+01:00:00" })],
  ["30m before sunset", sun({ event: "sunset", offset: "-00:30:00" })],
  ["every 5 minutes", pattern({ minutes: "/5" })],
  ["every hour", pattern({ hours: "/1" })],
  ["every 7 minutes", undefined],
  ["every 0m", undefined],
  ["startup", { trigger: "homeassistant", event: "start" }],
  ["every", undefined],
  ["hallway", undefined],
] as const)
  test("trigger: " + query, () => {
    assert.deepEqual(read(query, "trigger"), expected);
  });

for (const [query, expected] of [
  ["after sunset", { condition: "sun", after: "sunset" }],
  ["before 7:30", { condition: "time", before: "07:30:00" }],
  [
    "after 22:00 before 6:00",
    { condition: "time", after: "22:00:00", before: "06:00:00" },
  ],
  [
    "between sunset and sunrise",
    { condition: "sun", after: "sunset", before: "sunrise" },
  ],
  ["after sunset before 23:00", undefined],
  ["weekend", { condition: "time", weekday: ["sat", "sun"] }],
  ["fridays and mon", { condition: "time", weekday: ["mon", "fri"] }],
  ["sunset", undefined],
] as const)
  test("condition: " + query, () => {
    assert.deepEqual(read(query, "condition"), expected);
  });

test("a duration is a step on its own", () => {
  for (const query of ["5m", "wait 5m", "delay 5 minutes"])
    assert.deepEqual(read(query, "action"), { delay: "00:05:00" }, query);
  assert.equal(read("wait", "action"), undefined);
});

// VS Code closes an empty list, and a digit does not open it again.
for (const [kind, whole] of [
  ["trigger", "every 15m"],
  ["trigger", "at 7:30"],
  ["trigger", "7:30"],
  ["trigger", "sunset"],
  ["condition", "after 8:00"],
  ["condition", "between 8:00 and 22:00"],
  ["action", "5m"],
  ["action", "wait 10m"],
] as const)
  test("suggestions stay open while typing " + whole, () => {
    for (let length = 0; length <= whole.length; length++) {
      const typed = whole.slice(0, length);
      assert.ok(spokenTimes(typed, kind).length, JSON.stringify(typed));
    }
    const [{ label }] = spokenTimes(whole, kind);
    assert.equal(label, whole);
  });

test("a name is not finished as a time", () => {
  assert.deepEqual(spokenTimes("hallway", "trigger"), []);
  assert.deepEqual(spokenTimes("bedroom 2", "action"), []);
});
