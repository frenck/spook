import assert from "node:assert/strict";
import test from "node:test";

import { visibilityProblems } from "../../../../src/editor/dashboards/visibility/problems.ts";

const base =
  "views:\r\n  - title: 🌙\r\n    sections:\r\n      - visibility:\r\n          - ";
test("visibility typo fixes preserve quotes and comments in nested checks", () => {
  const text =
    base +
    `condition: or
            conditions:
              - condition: "numeric_stat" # outside
                below: sensor.limit
              - condition: time
                'weekdys': [fri]
              - condition: location
                target: {}
                match_mode: active_zon`;
  const found = visibilityProblems(text);
  assert.deepEqual(
    found.map((p) => [text.slice(p.start, p.end), p.replacement, p.code]),
    [
      ["numeric_stat", "numeric_state", "dashboard.visibility.condition"],
      ["weekdys", "weekdays", "dashboard.visibility.field"],
      ["active_zon", "active_zone", "dashboard.visibility.option"],
    ],
  );
});

test("incomplete rules and contradictory limits point to the condition type", () => {
  for (const payload of [
    "state, state: null",
    "numeric_state",
    "numeric_state, above: 3, below: 3",
    "numeric_state, above: 8, below: 3",
    "time, weekdays: []",
    "time, after: '24:00'",
    "time, before: '00:60:10'",
    "time, after: '15:00', before: '15:00'",
    "location, away: false",
    "location, locations: [home], target: {}",
    "view_columns",
    "screen",
    "user",
    "and",
    "or",
    "not",
  ]) {
    const text = base + "{condition: " + payload + "}";
    const issues = visibilityProblems(text);
    assert.equal(issues.length, 1, payload);
    const [p] = issues;
    assert.equal(p.code, "dashboard.visibility.rule", payload);
    assert.equal(text.slice(p.start, p.end), payload.split(",")[0]);
    assert.equal(p.replacement, undefined);
  }
});

test("accept inherited entities, server conditions, numeric references and overnight windows", () => {
  for (const payload of [
    "state, state: 'on'",
    "state, state_not: [unknown, unavailable]",
    "state, state: 'on', state_not: 'off'",
    "numeric_state, above: 0",
    "numeric_state, above: sensor.limit, below: 12",
    "time, after: '23:00', before: '06:00'",
    "time, weekdays: [tue]",
    "time, after: '7:5:9'",
    "time, before: '{{ value }}'",
    "location, away: true",
    "location, locations: [home]",
    "location, target: {}",
    "view_columns, min: 0",
    "screen, media_query: '(min-width: 100px)'",
    "user, users: []",
    "and, conditions: []",
    "zone, zone: zone.work",
    "sun, after: sunset",
    "future_condition, arbitrary: true",
  ])
    assert.deepEqual(
      visibilityProblems(base + "{condition: " + payload + "}"),
      [],
      payload,
    );
});

test("avoid unsafe edits, custom payloads, indirect rules and duplicate keys", () => {
  for (const text of [
    base + "condition: !secret numeric_stat",
    base + "condition: '{{ a }}'",
    base + "condition: &ref numeric_stat",
    base + "condition: 'numeric_stat",
    base + "condition: state\n            state: !include state.yaml",
    base + "{condition: time, weekdays: [mon], weekdys: [thu]}",
    base + "{condition: state, state_not: 'off', stat: 'on'}",
    base +
      "{condition: state, state: 'on', entity_id: light.hall, entit: light.door}",
    base.replace("visibility:", "visibility: &shared") +
      "condition: numeric_stat",
    "views: [{cards: [{type: custom:widget, visibility: [{condition: numeric_stat}]}]}]",
    "strategy: {}\n" + base + "condition: numeric_stat",
    "conditions: [{condition: numeric_stat}]",
  ])
    assert.deepEqual(visibilityProblems(text), [], text);
});
