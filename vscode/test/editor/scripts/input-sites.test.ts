import assert from "node:assert/strict";
import test from "node:test";

import {
  sections,
  type ValidationSection,
} from "../../../src/editor/configuration/sections.ts";
import { scriptCallSites } from "../../../src/editor/scripts/input-sites.ts";

function calls(text: string, kind: ValidationSection["kind"] = "script") {
  return scriptCallSites({ text, kind, start: 0, end: text.length });
}

test("direct and background calls use absolute UTF-16 ranges inside quotes", () => {
  const text = `automation:
  - alias: 🌙
    triggers: !include triggers.yaml
    actions:
      - choose:
          - conditions: []
            sequence:
              - service: "script.run"
                data:
                  'name': !secret user
                  item: "{{ item }}"
        default:
          - action: 'script.turn_on'
            target: {entity_id: [script.renamed]}
            data:
              variables: {"entity_id": light.hall, mode: slow}`.replaceAll(
    "\n",
    "\r\n",
  );
  const [section] = sections(text, undefined);
  const found = scriptCallSites(section);
  assert.deepEqual(
    found.map(({ action, entity, fields }) => [
      action,
      entity,
      fields.map((field) => field.id),
    ]),
    [
      ["script.run", undefined, ["name", "item"]],
      ["script.turn_on", "script.renamed", ["entity_id", "mode"]],
    ],
  );
  for (const call of found) {
    assert.equal(text.slice(call.start, call.end), call.action);
    for (const field of call.fields)
      assert.equal(text.slice(field.start, field.end), field.id);
  }
});

test("absence of inputs is distinct from a dynamic argument mapping", () => {
  const found = calls(`sequence:
  - action: script.run
  - action: script.turn_on
    entity_id: script.renamed
  - action: script.turn_on
    data: {entity_id: script.other}
  - action: script.direct
    data: {variables: {mode: slow}}
  - action: script.no
    data: !include variables.yaml
  - service: script.turn_on
    target: {entity_id: script.renamed}
    data:
      variables: "{{ inputs }}"`);
  assert.deepEqual(
    found.map(({ action, entity, fields }) => [
      entity ?? action,
      fields.map((field) => field.id),
    ]),
    [
      ["script.run", []],
      ["script.renamed", []],
      ["script.other", []],
      ["script.direct", ["variables"]],
    ],
  );
});

test("exclude ambiguous and nonliteral calls, including unsafe parents", () => {
  for (const step of [
    "action: script.toggle",
    "action: script.reload",
    "action: script.turn_off",
    "action: script.turn_on",
    "action: !input script.run",
    "action: script.one\n    service: script.two",
    "action: script.run\n    data_template: {}",
    "action: script.run\n    data: {<<: *defaults}",
    "action: script.run\n    data: {'{{ key }}': x}",
    "action: script.run\n    data: &fields {mode: slow}",
    "action: script.run\n    data: {mode: a, mode: b}",
    "action: script.turn_on\n    target: {entity_id: [script.one, script.two]}",
    "action: script.turn_on\n    target: {entity_id: !secret script.one}",
    "action: script.turn_on\n    target: {entity_id: script.one, area_id: room}",
    "action: script.turn_on\n    data: {entity_id: script.one, variables: !input args}",
    "action: script.turn_on\n    data: {entity_id: script.one, '{{ other }}': x}",
    "action: light.turn_on\n    data: {sequence: [{action: script.fake}]}",
    "repeat: &loop {sequence: [{action: script.shared}]}",
  ])
    assert.deepEqual(calls("sequence:\n  - " + step), [], step);
  const valid = "sequence: [{action: script.run}]";
  for (const prefix of [
    "use_blueprint: {}\n",
    "blueprint: {}\n",
    "actions: []\n",
    "<<: *base\n",
  ])
    assert.deepEqual(calls(prefix + valid), []);
  assert.deepEqual(calls(valid, "dashboard"), []);
  assert.deepEqual(calls(valid, "automation"), []);
});
