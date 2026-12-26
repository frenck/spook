import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import { flowOutline } from "../../../src/editor/navigation/flow-outline.ts";
import type { OutlineItem } from "../../../src/editor/navigation/outline-item.ts";

function outline(text: string) {
  const root = parseDocument(text).contents;
  assert.ok(isMap(root));
  return flowOutline(root);
}

function names(items: OutlineItem[]): string[] {
  return items.flatMap((item) => [item.name, ...names(item.children)]);
}

test("automation sections use aliases and navigate to their actual YAML", () => {
  const source = `alias: 🌙 lights
trigger:
  platform: state
  entity_id: light.desk
condition:
  - condition: or
    conditions:
      - condition: time
      - "{{ ready }}"
action:
  - alias: "🌙 Bedtime"
    service: light.turn_off
    data:
      sequence: [{action: hidden.example}]
`;
  const result = outline(source);
  assert.deepEqual(names(result), [
    "Triggers",
    "state",
    "Conditions",
    "or",
    "time",
    "Template",
    "Actions",
    "🌙 Bedtime",
  ]);
  assert.equal(result[0].children[0].detail, "light.desk");
  const step = result[2].children[0];
  assert.equal(step.detail, "light.turn_off");
  assert.equal(
    source.slice(step.selectionStart, step.selectionEnd),
    '"🌙 Bedtime"',
  );
  assert.match(source.slice(step.start, step.end), /hidden.example/);
});

test("script branches keep conditions and actions under their own parent", () => {
  const [sequence] = outline(`sequence:
  - choose:
      - alias: Away
        conditions: {condition: state}
        sequence:
          - repeat:
              while: [{condition: time}]
              sequence:
                - parallel:
                    - sequence: [{action: light.toggle}]
                    - delay: 2
      - sequence: [{stop: Done}]
    default:
      - if: [{condition: zone}]
        then: [{wait_for_trigger: [{trigger: event}]}]
        else: [{event: home}]
`);
  const choose = sequence.children[0];
  assert.deepEqual(
    choose.children.map((item) => item.name),
    ["Away", "Option 2", "Default"],
  );
  assert.deepEqual(names(choose.children), [
    "Away",
    "Conditions",
    "state",
    "Sequence",
    "Repeat",
    "While",
    "time",
    "Sequence",
    "Parallel",
    "Sequence",
    "light.toggle",
    "Delay",
    "Option 2",
    "Sequence",
    "Stop",
    "Default",
    "If",
    "Conditions",
    "zone",
    "Then",
    "Wait for trigger",
    "event",
    "Else",
    "home",
  ]);
});

test("nested triggers, action conditions and partial drafts stay local", () => {
  const result = outline(`triggers:
  - triggers:
      - trigger: sun
actions:
  - &step
    condition: state
  - *step
  - action:
  - data: {action: ignored}
`);
  assert.deepEqual(names(result), [
    "Triggers",
    "Triggers",
    "sun",
    "Actions",
    "state",
    "Action",
  ]);
  assert.equal(result[1].children[0].kind, "condition");
});

test("nested scene shortcuts select the exact scene or alias in each branch", () => {
  const text = `sequence:
  - if: "{{ ready }}"
    then:
      - scene: scene.evening
      - scene: scene.evening
    else:
      - alias: Evening lights
        scene: scene.evening
      - action: script.run
        data: {scene: scene.hidden}
`;
  const [sequence] = outline(text);
  const [, then, otherwise] = sequence.children[0].children;
  assert.deepEqual(names(then.children), ["scene.evening", "scene.evening"]);
  assert.deepEqual(
    then.children.map((item) => item.selectionStart),
    [...text.matchAll(/scene\.evening/g)]
      .slice(0, 2)
      .map((match) => match.index),
  );
  assert.deepEqual(names(otherwise.children), ["Evening lights", "script.run"]);
  const step = otherwise.children[0];
  assert.equal(step.detail, "scene.evening");
  assert.equal(
    text.slice(step.selectionStart, step.selectionEnd),
    "Evening lights",
  );
});

test("parallel shorthand keeps each sequence and repeated wait at its original location", () => {
  const text = `actions:
  - parallel:
      - - alias: Wait for motion
          wait_for_trigger:
            - trigger: state
              entity_id: binary_sensor.motion
        - set_conversation_response: "Private response"
      - - alias: Wait for motion
          wait_for_trigger:
            - trigger: state
              entity_id: binary_sensor.motion
      - alias: Final branch
        sequence: [{stop: Done}]
`.replaceAll("\n", "\r\n");
  const branches = outline(text)[0].children[0].children;
  assert.deepEqual(names(branches), [
    "Branch 1",
    "Wait for motion",
    "state",
    "Set conversation response",
    "Branch 2",
    "Wait for motion",
    "state",
    "Final branch",
    "Stop",
  ]);
  assert.deepEqual(
    branches
      .slice(0, 2)
      .map((branch) => branch.children[0].children[0].selectionStart),
    [...text.matchAll(/state/g)].map((match) => match.index),
  );
});

test("list-valued condition shorthand outlines its implicit conjunction and nested conditions", () => {
  const text = `actions:
  - choose:
      - conditions:
          - condition:
              - "{{ ready }}"
              - or:
                  - condition: state
                  - condition: time
        sequence:
          - repeat:
              sequence: [{delay: 1}]
              until:
                - alias: Finished
                  condition:
                    - condition: time
                    - not: [{condition: state}]`;
  const choice = outline(text)[0].children[0].children[0];
  assert.deepEqual(names(choice.children), [
    "Conditions",
    "And",
    "Template",
    "Or",
    "state",
    "time",
    "Sequence",
    "Repeat",
    "Sequence",
    "Delay",
    "Until",
    "Finished",
    "time",
    "Not",
    "state",
  ]);
  const until = choice.children[1].children[0].children[1].children[0];
  assert.equal(until.detail, "And");
  assert.equal(until.kind, "condition");
  assert.equal(until.children[0].selectionStart, text.lastIndexOf("time"));
});
