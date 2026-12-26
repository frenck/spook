import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import {
  triggerDefinitions,
  triggerIds,
} from "../../../src/editor/automations/trigger-ids.ts";

test("count flattened trigger positions including disabled and named triggers", () => {
  const text = `triggers:
  - trigger: state
    alias: 🌙 Outside
    enabled: false
  - triggers:
      - platform: event
        id: "shared"
      - trigger: sun
        id: 'shared'
  - trigger: time
conditions:
  - condition: trigger
    id: ['shared', 3]
`.replaceAll("\n", "\r\n");
  const items = triggerIds(text);
  assert.ok(items);
  assert.deepEqual(
    items.map((item) => item.id),
    ["0", "shared", "shared", "3", "shared", "3"],
  );
  assert.deepEqual(
    items.map((item) => text.slice(item.start, item.end)),
    ["state", '"shared"', "'shared'", "time", "'shared'", "3"],
  );
  assert.equal(items[0].disabled, true);
  assert.equal(items[0].title, "🌙 Outside");
  assert.equal(items[3].implicit, true);
  const root = parseDocument(text).contents;
  assert.ok(isMap(root));
  assert.deepEqual(triggerDefinitions(root), items.slice(0, 4));
});

test("only index automation triggers and literal references in actual condition slots", () => {
  const items = triggerIds(`trigger:
  platform: event
  id: door
condition:
  condition: or
  conditions:
    - condition: trigger
      id: door
action:
  - wait_for_trigger:
      - trigger: event
        id: wait
  - choose:
      - conditions:
          - not:
              - condition: trigger
                id: ['door', '{{ dynamic }}']
        sequence:
          - repeat:
              while:
                - condition: trigger
                  id: missing
              sequence: []
  - action: notify.send_message
    data:
      condition: trigger
      id: payload
  - if:
      - condition: trigger
        id: parked
    enabled: false
    then: []
`);
  assert.ok(items);
  assert.deepEqual(
    items.map((item) => item.id),
    ["door", "door", "door", "missing", "parked"],
  );
  assert.equal(items.at(-1)?.disabled, true);
});

test("skip uncertain indexes instead of claiming a trigger is missing", () => {
  const base = "triggers: [{trigger: event}]\n";
  for (const text of [
    "actions: []",
    "triggers: [",
    "triggers: [{trigger: event, id: 2}]",
    "triggers: [{trigger: state, options: {id: other}}]",
    "triggers: [{triggers: [{triggers: []}]}]",
    "triggers: [{trigger: event, id: '{{ variable }}'}]",
    "triggers: [null, {trigger: event}]",
    "triggers: [ &a {trigger: event}, *a ]",
    "triggers:\n  - trigger: event\n    id: |-\n      multiline",
    base + "trigger: []",
    base + "use_blueprint: {}",
    base + "variables: {trigger: other}",
    base + "actions: [{action: x.y, response_variable: trigger}]",
  ])
    assert.equal(triggerIds(text), undefined, text);
});

test("returning the trigger from a stop does not shadow it in conditions", () => {
  const text = `triggers:
  - trigger: event
    id: door
conditions:
  - condition: trigger
    id: door
actions:
  - if: [{condition: trigger, id: missing}]
    then:
      - stop: Return the trigger
        response_variable: trigger
`;
  assert.deepEqual(
    triggerIds(text)?.map(({ role, id }) => [role, id]),
    [
      ["definition", "door"],
      ["reference", "door"],
      ["reference", "missing"],
    ],
  );
  for (const key of ["action", "service"])
    assert.equal(
      triggerIds(
        text.replace("stop: Return the trigger", key + ": script.read"),
      ),
      undefined,
    );
});
