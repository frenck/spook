import assert from "node:assert/strict";
import test from "node:test";

import {
  sections,
  type ValidationSection,
} from "../../../../src/editor/configuration/sections.ts";
import { calls } from "../../../../src/editor/validation/capabilities/calls.ts";

function collect(text: string, kind: ValidationSection["kind"] = "automation") {
  return calls({ text, start: 0, end: text.length, kind });
}

test("nested linked calls preserve absolute key, target and value spans including quotes", () => {
  const file = `- alias: Other
  actions: []
- alias: Lights
  actions:
    - if: []
      then:
        - action: light.turn_on
          target: {entity_id: ['light.hall', light.desk]}
          data:
            "effect": 'Slow pulse' # comment
            brightness: 128
        - service: light.turn_off
          data: {entity_id: light.hall}
`.replaceAll("\n", "\r\n");
  const result = sections(file, "automation").flatMap(calls);
  function range(raw: string) {
    const start = file.lastIndexOf(raw);
    assert.ok(start >= 0);
    return { start, end: start + raw.length };
  }
  assert.deepEqual(result, [
    {
      action: "light.turn_on",
      targets: [
        { id: "light.hall", ...range("'light.hall'") },
        { id: "light.desk", ...range("light.desk") },
      ],
      fields: [
        {
          name: "effect",
          ...range('"effect"'),
          value: { text: "Slow pulse", quote: "'", ...range("'Slow pulse'") },
        },
        { name: "brightness", ...range("brightness") },
      ],
    },
    {
      action: "light.turn_off",
      targets: [{ id: "light.hall", ...range("light.hall") }],
      fields: [],
    },
  ]);
});

test("capture target-only calls and explicit dashboard gestures", () => {
  const script =
    "sequence: [{action: light.turn_off, target: {entity_id: light.hall}}]";
  assert.deepEqual(collect(script, "script")[0].fields, []);
  const text = `views:
  - cards:
      - type: button
        tap_action:
          action: perform-action
          perform_action: light.turn_on
          target: {entity_id: light.hall}
          data: {effect: pulse}
        hold_action:
          action: call-service
          service: light.turn_off
          service_data: {entity_id: light.desk}`;
  const result = collect(text, "dashboard");
  assert.deepEqual(
    result.map((call) => call.targets[0].id),
    ["light.hall", "light.desk"],
  );
  assert.equal(result[0].fields[0].value?.text, "pulse");
  assert.deepEqual(
    collect(text.replace("button", "custom:button"), "dashboard"),
    [],
  );
});

test("preserve keys but skip ambiguous, templated and multiline options", () => {
  const step = `actions:
  - action: select.select_option
    target: {entity_id: select.room}
    data:
      option: `;
  for (const value of [
    "ON",
    "off",
    "yes",
    "No",
    "12:30",
    "2026-01-02",
    "true",
    "null",
    "~",
    "1.5",
    "[red, blue]",
    "{red: blue}",
    "'{{ option }}'",
    "'{% set x = 1 %}'",
    "|\n        red",
    "'red\n        blue'",
  ]) {
    const field = collect(step + value)[0].fields[0];
    assert.equal(field.name, "option");
    assert.equal(field.value, undefined, value);
  }
  for (const [text, quote] of [
    ["Slow pulse", ""],
    ["on", "'"],
    ["12:30", '"'],
  ]) {
    const raw = quote + text + quote;
    assert.deepEqual(collect(step + raw)[0].fields[0].value, {
      text,
      quote,
      start: step.length,
      end: step.length + raw.length,
    });
  }
});

test("never infer targets from partial selections, tags or aliases", () => {
  const step = `actions:
  - action: light.turn_on
    target: {entity_id: light.hall}
    data: {effect: pulse}`;
  for (const text of [
    step.replace("light.hall", "all"),
    step.replace("light.hall", "[light.hall, '{{ other }}']"),
    step.replace("light.hall", "light.hall, device_id: desk"),
    step.replace("light.hall", "light.hall, exclude: {label_id: desk}"),
    step.replace("light.hall", "!input room"),
    step.replace("light.hall", "!secret room"),
    step.replace("effect:", "entity_id: light.other, effect:"),
    step.replace("effect:", "'{{ field }}': light.desk, effect:"),
    step.replace("effect:", "area_id: house, effect:"),
    step.replace("target:", "service: light.turn_off\n    target:"),
    step.replace("data:", "data_template:"),
    step.replace("target:", "target: &shared"),
    "variables: {room: &room light.hall}\n" +
      step.replace("light.hall", "*room"),
    "use_blueprint: {path: test.yaml}\n" + step,
    step.replace("actions:", "variables:"),
  ])
    assert.deepEqual(collect(text), [], text);
});
