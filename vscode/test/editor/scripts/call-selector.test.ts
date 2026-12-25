import assert from "node:assert/strict";
import test from "node:test";

import { scriptCallSelector } from "../../../src/editor/scripts/call-selector.ts";

function inspect(yaml: string) {
  return scriptCallSelector(yaml.replace("¦", ""), yaml.indexOf("¦"));
}

test("direct calls keep the exact case of script inputs, quoted spans and existing list values", () => {
  const text = `alias: 🌙
triggers: !include triggers.yaml
actions:
  - choose:
      - conditions: []
        sequence:
          - service: 'script.stars'
            data:
              secret: !secret name
              'My-Lights':
                - light.room
                - "light.h¦" # keep
                - light.kitchen`.replaceAll("\n", "\r\n");
  const result = inspect(text);
  assert.ok(result && result.position.kind === "value");
  assert.equal(result.action, "script.stars");
  assert.equal(result.scriptEntity, undefined);
  assert.equal(result.position.input, "My-Lights");
  assert.equal(result.position.list, true);
  assert.deepEqual(result.position.existing, ["light.room", "light.kitchen"]);
  assert.equal(
    text.replace("¦", "").slice(result.position.start, result.position.end),
    '"light.h"',
  );
});

test("launch inputs resolve through one entity rather than guessing an action name", () => {
  const prefix = `sequence:
  - action: script.turn_on
    target: {entity_id: [script.renamed]}
    data:
      variables:
        destination:
          area_id: room
          `;
  const result = inspect(
    prefix + "entity_id:\n            - light.porch\n            - light.¦",
  );
  assert.ok(result && result.position.kind === "value");
  assert.equal(result.action, "script.turn_on");
  assert.equal(result.scriptEntity, "script.renamed");
  assert.equal(result.position.input, "destination");
  assert.equal(result.position.field, "entity_id");
  assert.deepEqual(result.position.existing, ["light.porch"]);
  const field = inspect(prefix + "dev¦")?.position;
  assert.ok(field?.kind === "field");
  assert.deepEqual([...field.used], ["area_id"]);
  const value = inspect(prefix + "label_id: ¦")?.position;
  assert.ok(value?.kind === "value");
  assert.equal(value.field, "label_id");
  assert.equal(value.list, false);
});

test("selector values belong only to the actual input pair", () => {
  for (const [action, data] of [
    ["script.stars", "    data:\n      destination: ¦"],
    [
      "script.turn_on",
      "    data:\n      entity_id: script.stars\n      variables:\n        destination: ¦",
    ],
  ]) {
    const value = inspect("sequence:\n  - action: " + action + "\n" + data);
    assert.equal(value?.position.input, "destination");
    assert.equal(value?.action, action);
  }
  for (const step of [
    "action: light.turn_on\n    data:\n      lamp: ¦",
    "action: script.turn_on\n    target: {entity_id: script.stars}\n    data:\n      lamp: ¦",
    "action: script.stars\n    data:\n      '{{ key }}': x\n      lamp: ¦",
    "action: script.stars\n    data: &args\n      lamp: ¦",
    "action: script.stars\n    data:\n      lamp: light.a\n      lamp: ¦",
    "action: script.stars\n    data:\n      lamp: !secret ¦",
    "action: script.stars\n    data:\n      lamp:\n        - !secret x\n        - ¦",
    "action: script.stars\n    data_template: {}\n    data:\n      lamp: ¦",
    "action: script.stars\n    target:\n      entity_id: ¦",
    "action: script.stars\n    data:\n      lamp:\n        unrelated: ¦",
  ])
    assert.equal(inspect("sequence:\n  - " + step), undefined, step);
  for (const target of [
    "[script.a,script.b]",
    "'{{ target }}'",
    "!secret script.a",
    "script.a, area_id: room",
  ]) {
    assert.equal(
      inspect(`sequence:
  - action: script.turn_on
    target: {entity_id: ${target}}
    data:
      variables:
        lamp: ¦`),
      undefined,
      target,
    );
  }
});
