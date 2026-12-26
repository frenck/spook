import assert from "node:assert/strict";
import test from "node:test";

import type { ValidationSection } from "../../../src/editor/configuration/sections.ts";
import { durationProblems } from "../../../src/editor/validation/duration.ts";

function problemsIn(text: string, kind: ValidationSection["kind"]) {
  return durationProblems({ kind, text, start: 0, end: text.length });
}

test("select exact literal units through nested steps and keep quotes intact", () => {
  const text = `alias: 🌙
sequence:
  - choose:
      - conditions:
          - condition: state
            for: {minute: 1}
        sequence:
          - delay: {'seocnds': 2} # keep
  - wait_template: "{{ ready }}"
    timeout:
      "millisecond": 1
  - wait_for_trigger:
      - platform: state
        for: {minute: 3}
    timeout: {hour: 1}`.replaceAll("\n", "\r\n");
  const results = problemsIn(text, "script");
  assert.deepEqual(
    results.map(({ start, end, replacement }) => [
      text.slice(start, end),
      replacement,
    ]),
    [
      ["minute", "minutes"],
      ["seocnds", "seconds"],
      ["millisecond", "milliseconds"],
      ["minute", "minutes"],
      ["hour", "hours"],
    ],
  );
  assert.equal(results[3].start, text.lastIndexOf("minute"));
  let fixed = text;
  for (const { start, end, replacement } of results.reverse())
    fixed = fixed.slice(0, start) + replacement + fixed.slice(end);
  assert.match(fixed, /'seconds': 2} # keep/);
  assert.deepEqual(problemsIn(fixed, "script"), []);
});

test("unknown units on classic triggers are reported without guessing or duplicating keys", () => {
  const text = `triggers:
  - trigger: numeric_state
    for: {weeks: 1}
  - trigger: template
    for: {day: 1, days: 2}
  - platform: state
    for: {minutess: 1}
actions:
  - delay: {days: 1, hours: 2, minutes: 3, seconds: 4, milliseconds: 5}`;
  assert.deepEqual(
    problemsIn(text, "automation").map(({ start, end, replacement }) => [
      text.slice(start, end),
      replacement,
    ]),
    [
      ["weeks", undefined],
      ["day", undefined],
      ["minutess", "minutes"],
    ],
  );
});

test("leave templates, merged or tagged mappings and unrelated data alone", () => {
  for (const source of [
    "actions: [{delay: {minute: '{{ number }}'}}]",
    "actions: [{delay: {'{{ unit }}': 2, minute: 3}}]",
    "actions: [{delay: {minute: !secret value}}]",
    "actions: [{delay: {minute: null}}]",
    "actions: [{delay: {minute: 1, minute: 2}}]",
    "actions: [{delay: {<<: {minutes: 1}, minute: 1}}]",
    "actions: &steps [{delay: {minute: 2}}]",
    "actions: [{action: timer.start, data: {delay: {minute: 3}}}]",
    "actions: [{action: timer.start, timeout: {minute: 2}}]",
    "actions: [{delay: {minute: 1}, event: test}]",
    "actions: [{wait_template: test, wait_for_trigger: [], timeout: {minute: 1}}]",
    "trigger: {platform: state, trigger: state, for: {minute: 1}}",
    "trigger: {platform: light.turned_off, for: {minute: 1}}",
    "conditions: [{condition: numeric_state, for: {minute: 2}}]",
    "use_blueprint: {}\nactions: [{delay: {minute: 1}}]",
    "action: []\nactions: [{delay: {minute: 1}}]",
  ])
    assert.deepEqual(problemsIn(source, "automation"), [], source);
  assert.deepEqual(
    problemsIn("actions: [{delay: {minute: 1}}]", "dashboard"),
    [],
  );
});

test("do not choose between competing misspellings of the same unit", () => {
  const text = "sequence: [{delay: {sec: 1, second: 2, mins: 3}}]";
  assert.deepEqual(
    problemsIn(text, "script").map((item) => item.replacement),
    [undefined, undefined, "minutes"],
  );
});
