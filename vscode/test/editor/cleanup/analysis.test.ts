import assert from "node:assert/strict";
import test from "node:test";

import {
  cleanupProblems,
  suggestions,
} from "../../../src/editor/cleanup/analysis.ts";
import { fakeDocument } from "../../document.ts";

const yaml = `alias: Night
trigger:
  - platform: state
    entity_id: light.hall
  - trigger: device
    device_id: abc
condition: []
action:
  - service_template: "{{ chosen }}"
    data_template: {service: preserve}
  - event: bedtime
    event_data_template: {value: "{{ level }}"}
`;
test("managed drafts support independent cleanup warnings and safe bulk edits offline", () => {
  const doc = fakeDocument(yaml);
  const problems = (legacy: boolean, device: boolean) =>
    cleanupProblems(doc, "automation", legacy, device).map(({ start, end }) =>
      yaml.slice(start, end),
    );
  assert.deepEqual(problems(false, true), ["device"]);
  assert.deepEqual(problems(true, false), [
    "trigger",
    "condition",
    "action",
    "platform",
    "service_template",
    "data_template",
    "event_data_template",
  ]);
  assert.deepEqual(problems(true, true), [...problems(true, false), "device"]);
  assert.deepEqual(problems(false, false), []);
  let output = yaml;
  for (const { start, end, text } of suggestions(doc, "automation")
    .flatMap((f) => f.changes)
    .sort((a, b) => b.start - a.start))
    output = output.slice(0, start) + text + output.slice(end);
  assert.equal(
    output,
    `alias: Night
triggers:
  - trigger: state
    entity_id: light.hall
  - trigger: device
    device_id: abc
conditions: []
actions:
  - action: "{{ chosen }}"
    data: {service: preserve}
  - event: bedtime
    event_data: {value: "{{ level }}"}
`,
  );
  assert.deepEqual(
    suggestions(
      fakeDocument(() => output, { version: 2 }),
      "automation",
    ),
    [],
  );
});
test("editing a package invalidates cleanup results and leaves unrelated YAML alone", () => {
  let text = "automation:\n  - trigger: {platform: device}\n    action: []";
  const doc = fakeDocument(() => text);
  assert.equal(cleanupProblems(doc, undefined, true, true).length, 4);
  assert.deepEqual(cleanupProblems(doc, "fragment", true, true), []);
  doc.version++;
  text = "automation:\n  - triggers: []\n    actions: []";
  assert.deepEqual(cleanupProblems(doc, undefined, true, true), []);
});

test("template data cleanups require the owning action", () => {
  const doc = fakeDocument(
    "sequence: [{stop: end, data_template: {}}, {action: light.turn_on, event_data_template: {}}]",
  );
  assert.deepEqual(suggestions(doc, "script"), []);
});
