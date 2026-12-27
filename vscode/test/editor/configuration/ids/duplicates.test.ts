import assert from "node:assert/strict";
import test from "node:test";

import { duplicateIds } from "../../../../src/editor/configuration/ids/duplicates.ts";
import { fakeDocument } from "../../../document.ts";

// The lines of the second one, with the line of the first one behind it.
function duplicates(text: string, area = "root") {
  const line = (offset: number) => text.slice(0, offset).split("\n").length;
  return duplicateIds(fakeDocument(text), area, "test.yaml").map(
    ({ start, first }) => [line(start), line(first.start)],
  );
}

test("find a copy that still has the ID of the original", () => {
  const automation = "- id: hall\n  triggers: []\n  actions: []\n";
  assert.deepEqual(duplicates(automation.repeat(3), "automation"), [
    [4, 1],
    [7, 1],
  ]);
  assert.deepEqual(
    duplicates("- id: 1\n  name: a\n- id: '1'\n  name: b", "scene"),
    [[3, 1]],
  );
  assert.deepEqual(
    duplicates("- sensor:\n    - unique_id: a\n    - unique_id: a", "template"),
    [[3, 2]],
  );
  assert.deepEqual(
    duplicates(
      "mqtt:\n  - sensor:\n      unique_id: a\n  - sensor:\n      unique_id: a",
    ),
    [[5, 3]],
  );
  assert.deepEqual(
    duplicates(
      "- platform: rest\n  unique_id: a\n- platform: rest\n  unique_id: a",
      "sensor",
    ),
    [[4, 2]],
  );
  assert.deepEqual(
    duplicates(
      "sensor:\n  - platform: rest\n    unique_id: a\nrest:\n  - resource: b\n    sensor:\n      - unique_id: a",
    ),
    [[7, 3]],
  );
  assert.deepEqual(
    duplicates(
      "humidifier:\n  - platform: generic_hygrostat\n    unique_id: a\ngeneric_hygrostat:\n  - unique_id: a",
    ),
    [[5, 3]],
  );
  assert.deepEqual(
    duplicates(
      "binary_sensor:\n  - platform: trend\n    sensors:\n      b: {unique_id: a}\n      c: {unique_id: a}",
    ),
    [[5, 4]],
  );
  assert.deepEqual(
    duplicates("person:\n  - name: a\n    id: a\n  - name: b\n    id: a"),
    [[5, 3]],
  );
});

test("the same ID for another kind of thing is fine", () => {
  for (const [text, area] of [
    [
      "- sensor:\n    unique_id: a\n  binary_sensor:\n    unique_id: a",
      "template",
    ],
    // The one of the block goes in front.
    [
      "- unique_id: a\n  sensor: {unique_id: x}\n- unique_id: b\n  sensor: {unique_id: x}",
      "template",
    ],
    ["mqtt:\n  - sensor:\n      unique_id: a\n  - switch:\n      unique_id: a"],
    [
      "- platform: rest\n  unique_id: a\n- platform: snmp\n  unique_id: a",
      "sensor",
    ],
    [
      "sensor:\n  - platform: rest\n    unique_id: a\nrest:\n  - binary_sensor:\n      - unique_id: a",
    ],
    ["mqtt:\n  - sensor:\n      unique_id: a\nsql:\n  - unique_id: a"],
    // Spook does not know how this one keeps its entities.
    [
      "sensor:\n  - platform: b\n    unique_id: a\n  - platform: b\n    unique_id: a",
    ],
    ["- triggers:\n    - id: a\n    - id: a\n  actions: []", "automation"],
    ["- platform: enocean\n  id: 1\n- platform: enocean\n  id: 1", "light"],
    ["- unique_id: !secret a\n- unique_id: !secret a", "sensor"],
    ["- id:\n  name: a\n- id:\n  name: b", "scene"],
  ] as [string, string?][])
    assert.deepEqual(duplicates(text, area), [], text);
});
