import assert from "node:assert/strict";
import test from "node:test";
import { calledScripts } from "../../../../src/editor/automations/wrap/calls.ts";

const ids = (text: string) => calledScripts(text).map(({ id }) => id);

test("every step that calls a script by its own action counts", () => {
  const text = `alias: Evening
triggers: []
actions:
  - action: script.lights
  - service: "script.old_words"
  - if: []
    then:
      - action: script.deeper
  - action: light.turn_on
  - action: script.turn_on
    target:
      entity_id: script.by_entity
`;
  assert.deepEqual(ids(text), ["lights", "old_words", "deeper"]);
  const [first] = calledScripts(text);
  assert.equal(text.slice(first.start, first.end), "script.lights");
});

test("steps in the inputs of a blueprint count too", () => {
  assert.deepEqual(
    ids(`use_blueprint:
  path: a.yaml
  input:
    then:
      - action: script.lights
`),
    ["lights"],
  );
});

test("what a call gives along, and what is not a name, is no call", () => {
  assert.deepEqual(
    ids(`actions:
  - action: notify.phone
    data:
      actions:
        - action: script.a_button
  - action: "{{ 'script.lights' }}"
  - action: !secret script.lights
  - action:
  - variables:
      action: script.a_value
`),
    [],
  );
});

test("YAML that cannot be read calls nothing", () => {
  for (const text of [
    "",
    "- action: script.lights",
    "actions: [action: script.lights",
  ])
    assert.deepEqual(ids(text), []);
});
