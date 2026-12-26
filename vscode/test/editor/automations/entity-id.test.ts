import assert from "node:assert/strict";
import test from "node:test";

import { generateId } from "../../../src/editor/automations/generate-id.ts";

function insert(input: string, area = "root", path = "configuration.yaml") {
  const offset = input.indexOf("⌖");
  const text = input.replace("⌖", "");
  const edit = generateId(
    text,
    offset,
    { kind: "package", managed: false, file: { area, path } },
    () => "fresh",
  );
  if (edit)
    return text.slice(0, edit.offset) + edit.text + text.slice(edit.offset);
}

test("generate entity IDs in labeled template blocks and includes without changing the block ID", () => {
  assert.equal(
    insert(
      "template lights:\r\n  - unique_id: room\r\n    sensor:\r\n      - name: Li⌖ght # keep",
    ),
    "template lights:\r\n  - unique_id: room\r\n    sensor:\r\n      - unique_id: fresh\r\n        name: Light # keep",
  );
  assert.equal(
    insert(
      "- binary_sensor:\n    default_entity_id: binary_sensor.ha⌖ll",
      "template",
    ),
    "- binary_sensor:\n    unique_id: fresh\n    default_entity_id: binary_sensor.hall",
  );
  assert.equal(
    insert(
      "lighting:\n  template:\n    - sensor:\n        - unique_id: '⌖' # keep",
      "packages",
    ),
    "lighting:\n  template:\n    - sensor:\n        - unique_id: 'fresh' # keep",
  );
});
test("generate IDs for scenes and preserve comments and quotes", () => {
  assert.equal(insert("- id:   ⌖", "scene"), "- id:   fresh");
  assert.equal(insert("- name: Ha⌖ll", "scene"), "- id: fresh\n  name: Hall");
  assert.equal(
    insert("scene:\n  - id:⌖ # keep"),
    "scene:\n  - id: fresh # keep",
  );
  assert.equal(insert('scene:\n  - id: "⌖"'), 'scene:\n  - id: "fresh"');
});
test("skip identities, custom platforms, nested data and ambiguous YAML", () => {
  for (const text of [
    "template:\n  - unique_id:⌖\n    sensor: []",
    "template:\n  - sensor:\n      - name: Hall⌖\n        unique_id: old",
    "template:\n  - sensor:\n      - name: Hall⌖\n        unique_id:",
    "template:\n  - sensor:\n      - attributes:\n          name: Hall⌖",
    "template:\n  - sensor:\n      - unique_id:⌖\n          previous",
    "template:\n  - sensor:\n      - name: Hall # no⌖",
    "scene:\n  - name: Ha⌖ll\n    id: 1",
    "scene:\n  - platform: custom\n    name: Ha⌖ll",
    "scene:\n  - name: fresh⌖",
    "scene:\n  - <<: *base\n    name: Ha⌖ll",
    'scene:\n  - id: "existing⌖"',
    "scene:\n  - id: !secret ⌖key",
    "scene:\n  - name: |\n      name: Ha⌖ll",
    "scene:\n  - id: # no⌖",
  ])
    assert.equal(insert(text), undefined, text);
  assert.equal(insert("- name: Ha⌖ll", "scene", "secrets.yaml"), undefined);
});
