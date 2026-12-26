import assert from "node:assert/strict";
import test from "node:test";

import { actionTargets } from "../../../src/editor/completion/action-targets.ts";

function targets(draft: string, action = "light.turn_on") {
  return actionTargets(draft.replace("|", ""), draft.indexOf("|"), action);
}

test("resolve only the nested action owning a partial or empty option", () => {
  const script = `sequence:
  - action: light.turn_on
    target: {entity_id: light.other}
    data: {effect: flash}
  - choose:
      - sequence:
          - action: light.turn_on
            target:
              entity_id:
                - light.hall
                - 'light.desk'
                - light.hall
            data:
              effect: `;
  for (const value of [
    "|",
    "'|'",
    "'fl|",
    '"fl|',
    "fl|ash",
    "[a, |]",
    "\n                - |",
  ]) {
    assert.deepEqual(
      targets(script + value),
      ["light.hall", "light.desk"],
      value,
    );
  }
  assert.deepEqual(targets(script + "|", "switch.turn_on"), []);
});

test("read entity IDs later in the same legacy service data", () => {
  const draft = `action:
  service: light.turn_on
  data:
    effect: |
    entity_id: [light.hall, light.desk]`;
  assert.deepEqual(targets(draft), ["light.hall", "light.desk"]);
  assert.deepEqual(
    targets(draft.replace("[light.hall, light.desk]", "light.hall")),
    ["light.hall"],
  );
});

test("resolve dashboard gestures independently of the card entity", () => {
  const card = `views:
  - cards:
      - type: button
        entity: light.other
        tap_action:
          action: perform-action
          perform_action: light.turn_on
          target: {entity_id: light.hall}
          data: {effect: |}`;
  assert.deepEqual(targets(card), ["light.hall"]);
  assert.deepEqual(targets(card.replace("button", "custom:button-card")), []);
  assert.deepEqual(
    targets(
      card
        .replace("perform-action", "call-service")
        .replace("perform_action", "service")
        .replace("data:", "service_data:"),
    ),
    ["light.hall"],
  );
});

test("reject partial, indirect, ambiguous and unrelated targets", () => {
  const step = `actions:
  - action: light.turn_on
    target: {entity_id: light.hall}
    data: {effect: |}`;
  for (const draft of [
    step.replace("light.hall", "[light.hall, '{{ other }}']"),
    step.replace("light.hall", "all"),
    step.replace("light.hall", "!input lamp"),
    step.replace("light.hall", "light.hall, exclude: {label_id: away}"),
    step.replace("light.hall", "light.hall, area_id: hall"),
    step.replace("entity_id: light.hall", "device_id: hall"),
    step.replace("effect:", "entity_id: light.desk, effect:"),
    step.replace("effect:", "floor_id: first, effect:"),
    step.replace("target:", "service: light.turn_on\n    target:"),
    step.replace("actions:", "variables:"),
    step.replace("target:", "target: &shared"),
    step.replace("effect: |", "details: {effect: |}"),
  ])
    assert.deepEqual(targets(draft), [], draft);
});

test("resolve data field keys only when requested, preserving nearby values", () => {
  const step = `actions:
  - action: light.turn_on
    target: {entity_id: light.hall}
    data:
      `;
  const atKey = (draft: string) =>
    actionTargets(
      draft.replace("|", ""),
      draft.indexOf("|"),
      "light.turn_on",
      true,
    );
  for (const key of [
    "|",
    "ef|",
    "ef|fect",
    "effect|: flash",
    "|effect: flash",
  ]) {
    assert.deepEqual(atKey(step + key), ["light.hall"], key);
    assert.deepEqual(targets(step + key), [], key);
  }
  assert.deepEqual(atKey(step + "effect: |"), []);
  assert.deepEqual(atKey(step + "nested:\n        |"), []);
  assert.deepEqual(atKey(step + "area_|id: hall"), []);
  assert.deepEqual(atKey(step + "ef|\n      entity_id: light.desk"), []);
  assert.deepEqual(
    atKey(
      "sequence:\n  - action: light.turn_on\n    data:\n      |\n      entity_id: light.desk",
    ),
    ["light.desk"],
  );
});
