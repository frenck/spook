import assert from "node:assert/strict";
import test from "node:test";

import { inputEntities } from "../../../src/editor/blueprints/entity-inputs.ts";

const single = { entity: {} };
const multiple = { entity: { multiple: true } };
const target = { target: {} };

test("resolve literal references by input key offset across instances and unrelated tags", () => {
  const text = `# 👻
automation:
  - use_blueprint:
      path: a.yaml
      input:
        "lamp": 'light.hall'
        devices: [light.left, "light.right"]
  - use_blueprint:
      path: b.yaml
      input:
        lamp: light.text
        other: !secret name
script: !include scripts.yaml
`.replaceAll("\n", "\r\n");
  const selectors = new Map<number, unknown>([
    [text.indexOf('"lamp"'), single],
    [text.indexOf("devices:"), multiple],
    [text.indexOf("lamp:"), { text: {} }],
  ]);
  assert.deepEqual(
    inputEntities(text, selectors),
    ["light.hall", "light.left", "light.right"].map((id) => ({
      id,
      start: text.indexOf(id),
    })),
  );
});

test("read direct target entity IDs and lists in standalone input mappings", () => {
  for (const [text, selector] of [
    ["room: {entity_id: 'light.desk', device_id: light.unrelated}", target],
    ["room:\n  'entity_id': [light.desk, 'light.desk']", target],
    ["room:\n  entity_id:\n    - light.desk", target],
    ["room:\n  - light.desk", multiple],
    ["room: light.desk", { entity: null }],
  ] as const) {
    const hits = inputEntities(text, new Map([[0, selector]]));
    assert.deepEqual(
      hits,
      [...text.matchAll(/light\.desk/g)].map((match) => ({
        id: match[0],
        start: match.index,
      })),
    );
  }
});

test("skip indirect, malformed and incorrectly shaped inputs", () => {
  for (const [raw, selector] of [
    ["light.desk", multiple],
    ["[light.desk]", single],
    ["light.desk", { entity: { multiple: "true" } }],
    ["light.desk", { entity: {}, text: {} }],
    ["light.desk", { entity: false }],
    ["light.desk", target],
    ["{area_id: light.desk}", target],
    ["{nested: {entity_id: light.desk}}", target],
    ["{entity_id: !secret light.desk}", target],
    ["{entity_id: &ids [light.desk]}", target],
    ["!custom {entity_id: light.desk}", target],
    ["{<<: *base, entity_id: light.desk}", target],
    ["!input light.desk", single],
    ["&lamp light.desk", single],
    ["*lamp", single],
    ["'{{ light.desk }}'", single],
    ['"light.\\x64esk"', single],
    ["light.desk, light.hall", single],
    ["light.desk\nroom: light.other", single],
    ["light.desk\nbad: [", single],
  ] as const) {
    assert.deepEqual(
      inputEntities("room: " + raw, new Map([[0, selector]])),
      [],
      raw,
    );
  }
  for (const text of [
    "!custom\nroom: light.desk",
    "&anchor\nroom: light.desk",
    "!input room: light.desk",
  ])
    assert.deepEqual(
      inputEntities(text, new Map([[text.indexOf("room"), single]])),
      [],
      text,
    );
});
