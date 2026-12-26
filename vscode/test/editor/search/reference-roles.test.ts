import assert from "node:assert/strict";
import test from "node:test";

import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";
import { referenceRoles } from "../../../src/editor/search/reference-roles.ts";

function labels(text: string, kind: DocumentKind, id: string) {
  const roles = referenceRoles(text, kind, id);
  for (const offset of roles.keys())
    assert.equal(text.slice(offset, offset + id.length), id);
  return [...roles.values()];
}

test("automation entities follow the section that reads them", () => {
  const text = `alias: 👻
triggers:
  - trigger: state
    entity_id: light.hall
conditions:
  - condition: numeric_state
    entity_id: sensor.lux
actions:
  - action: light.turn_on
    target:
      entity_id: light.hall
  - if:
      - condition: state
        entity_id: light.hall
    then:
      - wait_for_trigger:
          - trigger: state
            entity_id: light.hall
      - action: light.turn_off
        data:
          entity_id: light.hall
`.replaceAll("\n", "\r\n");
  assert.deepEqual(labels(text, "automation", "light.hall"), [
    "Trigger",
    "Action",
    "Condition",
    "Trigger",
    "Action",
  ]);
  assert.deepEqual(labels(text, "automation", "sensor.lux"), ["Condition"]);
  assert.deepEqual(labels(text, "automation", "light.hall_2"), []);
});

test("script steps, nested conditions and triggers keep their own roles", () => {
  assert.deepEqual(
    labels(
      `sequence:
  - variables:
      entity_id: light.hall
  - action: light.turn_on
    target:
      entity_id: light.hall
  - if:
      - condition: state
        entity_id: light.hall
    then:
      - action: light.turn_off
        target:
          entity_id: light.hall
`,
      "script",
      "light.hall",
    ),
    ["Action", "Condition", "Action"],
  );
});

test("dashboard entities are displays, while custom cards stay opaque", () => {
  const text = `views:
  - badges: [light.hall]
    sections:
      - visibility:
          - condition: state
            entity: light.hall
        cards:
          - type: entities
            entities:
              - light.hall
              - entity: light.hall
                tap_action:
                  action: perform-action
                  target: {entity_id: light.hall}
          - type: custom:test
            entity: light.hall
`;
  const roles = referenceRoles(text, "dashboard", "light.hall");
  assert.equal(roles.size, 5);
  assert.deepEqual([...roles.values()], Array(5).fill("Display"));
  for (const offset of roles.keys())
    assert.equal(
      text.slice(offset, offset + "light.hall".length),
      "light.hall",
    );
});

test("comments, aliases, templates, blueprints and invalid drafts have no roles", () => {
  const prefix =
    "actions:\n  - action: light.turn_on\n    target:\n      entity_id: ";
  assert.deepEqual(
    labels(
      "actions:\n  - action: light.turn_on\n    target:\n      entity_id: light.hall # light.hall\n",
      "automation",
      "light.hall",
    ),
    ["Action"],
  );
  for (const value of ['"{{ light.hall }}"', "*lamp", "[light.hall"])
    assert.deepEqual(
      labels(
        "variables: {lamp: &lamp light.hall}\n" + prefix + value,
        "automation",
        "light.hall",
      ),
      [],
    );
  assert.deepEqual(
    labels(
      "use_blueprint: {}\n" + prefix + "light.hall",
      "automation",
      "light.hall",
    ),
    [],
  );
});

test("offsets are absolute UTF-16 positions after CRLF and astral characters", () => {
  const text =
    "# 👻\r\nactions:\r\n  - action: light.turn_on\r\n    target:\r\n      entity_id: light.hall\r\n";
  const offset = text.indexOf("light.hall");
  assert.deepEqual(
    [...referenceRoles(text, "automation", "light.hall")],
    [[offset, "Action"]],
  );
});
