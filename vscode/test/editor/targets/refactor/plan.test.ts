import assert from "node:assert/strict";
import test from "node:test";

import { planChanges } from "../../../../src/editor/targets/refactor/plan.ts";

const ref = { kind: "entity", id: "light.old", start: 0, end: 9 } as const;
const script = (value: string) =>
  `sequence:\n  - action: light.turn_on\n    target:\n      entity_id: ${value}\n`;

test("plan only literal targets with original file positions", () => {
  const text = `automation:
  - triggers:
      - trigger: state
        entity_id: 'light.old' # light.old
    actions: []
script:
  lamp:
    sequence:
      - action: light.turn_on
        target:
          entity_id: !secret light.old
      - action: light.turn_off
        entity_id: light.old
    alias: "{{ states('light.old') }}"
`.replaceAll("\n", "\r\n");
  const changes = planChanges({ text, kind: {} }, ref, "light.new");
  assert.deepEqual(changes, [
    {
      start: text.indexOf(ref.id),
      end: text.indexOf(ref.id) + 9,
      text: "light.new",
      line: 3,
      column: 20,
    },
    {
      start: text.lastIndexOf("light.old\r"),
      end: text.lastIndexOf("light.old\r") + 9,
      text: "light.new",
      line: 12,
      column: 19,
    },
  ]);
});

test("preserve quotes and quote a new boolean-like ID", () => {
  const text = `sequence:
  - action: light.turn_on
    target: {area_id: den, label_id: den, exclude: {area_id: "den"}}
`;
  const changes = planChanges(
    { text, kind: { domain: "script" } },
    { ...ref, kind: "area", id: "den" },
    "on",
  );
  assert.deepEqual(
    changes?.map((edit) => edit.text),
    ['"on"', "on"],
  );
});

test("distinguish no matches from unsafe edits", () => {
  const plan = (text: string) =>
    planChanges({ text, kind: "script" }, ref, "light.new");
  assert.deepEqual(plan(script("light.other")), []);
  for (const value of [
    "[light.old, 'light.new']",
    "[light.old, light.old]",
    "[light.old",
    "light.old\n      entity_id: light.new",
    "&lamp light.old",
  ])
    assert.equal(plan(script(value)), undefined);
  assert.equal(
    plan(script("light.old").replace("target:", "target: &block")),
    undefined,
  );
  assert.equal(
    planChanges({ text: script("light.old"), kind: "script" }, ref, "bad"),
    undefined,
  );
});

test("reject duplicate dashboard rows but allow the same entity on separate cards", () => {
  const text = `views:
  - cards:
      - type: entities
        entities: [light.old, {entity: light.new}]
      - type: entity
        entity: light.new
`;
  const plan = (text: string) =>
    planChanges({ text, kind: "dashboard" }, ref, "light.new");
  assert.equal(plan(text), undefined);
  assert.equal(plan(text.replace(", {entity: light.new}", ""))?.length, 1);
});
