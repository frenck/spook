import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import {
  isUseOf,
  scriptUses,
} from "../../../src/editor/used-by/script-uses.ts";

const hall = { action: "script.hall", entity: "script.hallway" };

function uses(text: string, dashboard = false) {
  const root = parseDocument(text).contents;
  assert.ok(isMap(root));
  return scriptUses(root, dashboard)
    .filter((use) => isUseOf(use, hall))
    .map(({ start, call }) => ({
      at: text.slice(start).split("\n")[0],
      ...call,
    }));
}

test("the action of a script hands over its data", () => {
  assert.deepEqual(
    uses(`actions:
  - action: script.hall
    data:
      room: hall
      level: 3
`),
    [{ at: "script.hall", names: ["room", "level"], positions: 0 }],
  );
});

test("a renamed script keeps its action, and has another entity", () => {
  // Another script can have the old name now.
  assert.deepEqual(
    uses(`actions:
  - action: script.turn_on
    target:
      entity_id: script.hall
  - action: script.hallway
`),
    [],
  );
  assert.equal(
    uses(`actions:
  - action: script.turn_on
    target:
      entity_id: script.hallway
`).length,
    1,
  );
});

test("script.turn_on takes one, several and a list in one line", () => {
  for (const target of [
    "script.hallway",
    "[script.other, script.hallway]",
    "script.other, script.hallway",
  ])
    assert.deepEqual(
      uses(`actions:
  - action: script.turn_on
    target:
      entity_id: ${target}
    data:
      variables:
        room: hall
`),
      [{ at: "script.turn_on", names: ["room"], positions: 0 }],
      target,
    );
});

test("homeassistant.turn_on and a toggle start it without anything", () => {
  for (const action of [
    "homeassistant.turn_on",
    "homeassistant.toggle",
    "script.toggle",
  ])
    assert.deepEqual(
      uses(`actions:
  - action: ${action}
    entity_id: script.hallway
`),
      [{ at: action, names: [], positions: 0 }],
    );
});

test("stopping it or looking at it is not a call", () => {
  assert.deepEqual(
    uses(`conditions:
  - condition: state
    entity_id: script.hallway
    state: "on"
actions:
  - action: script.turn_off
    target:
      entity_id: script.hallway
  - action: light.turn_on
    data:
      message: "{{ states('script.hall') }}"
`),
    [],
  );
});

test("values from a template or an anchor leave open what is missing", () => {
  assert.deepEqual(
    uses(`actions:
  - action: script.hall
    data: "{{ values }}"
`),
    [{ at: "script.hall", names: [], positions: 0, open: true }],
  );
  assert.equal(
    uses(`actions:
  - action: script.hall
    data:
      <<: {room: hall}
`)[0].open,
    true,
  );
});

test("steps inside another step and in a blueprint input count too", () => {
  assert.equal(
    uses(`actions:
  - choose:
      - conditions: []
        sequence:
          - action: script.hall
`).length,
    1,
  );
  assert.equal(
    uses(`use_blueprint:
  path: a/b.yaml
  input:
    done:
      - action: script.hall
        data: {room: hall}
`)[0].names?.[0],
    "room",
  );
});

test("a dashboard starts a script with a tap, or shows it", () => {
  const found = uses(
    `views:
  - cards:
      - type: button
        tap_action:
          action: perform-action
          perform_action: script.hall
          data: {room: hall}
      - type: tile
        entity: script.hallway
`,
    true,
  );
  assert.deepEqual(found, [
    { at: "script.hall", names: ["room"], positions: 0 },
    { at: "script.hallway" },
  ]);
});

test("an action on a dashboard is no use of the script with that entity", () => {
  // The script with the key night became script.hall after a rename.
  const root = parseDocument(`views:
  - cards:
      - type: button
        entity: script.shown
        tap_action:
          action: perform-action
          perform_action: script.hall
`).contents;
  assert.ok(isMap(root));
  assert.deepEqual(
    scriptUses(root, true).map(({ id, direct }) => [id, direct]),
    [
      ["script.hall", true],
      ["script.shown", false],
    ],
  );
});
