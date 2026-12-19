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
