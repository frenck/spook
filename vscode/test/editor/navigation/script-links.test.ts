import assert from "node:assert/strict";
import { LineCounter } from "yaml";
import test from "node:test";
import { scriptLinks } from "../../../src/editor/navigation/script-links.ts";

test("package definitions and nested calls retain literal UTF-16 ranges", () => {
  const text = `# 👻
script living:
  'arrival':
    sequence:
      - choose:
          - conditions: []
            sequence:
              - service: "script.lights"
  lights: !include bulbs.yaml
homeassistant:
  packages:
    night:
      automation evening:
        - actions:
            - action: script.turn_on
              target:
                entity_id: [script.arrival, 'script.lights', light.lamp]
`.replaceAll("\n", "\r\n");
  assert.deepEqual(
    scriptLinks(text).map(({ id, definition, start, end }) => [
      id,
      definition,
      text.slice(start, end),
    ]),
    [
      ["script.arrival", true, "arrival"],
      ["script.lights", false, "script.lights"],
      ["script.lights", true, "lights"],
      ["script.arrival", false, "script.arrival"],
      ["script.lights", false, "script.lights"],
    ],
  );
});

test("supports lists, dictionaries, blueprint instances and individual included scripts", () => {
  const text = "sequence:\n  - action: script.first\n";
  assert.deepEqual(
    scriptLinks(text, "script").map((l) => l.id),
    ["script.first"],
  );
  assert.deepEqual(
    scriptLinks(
      "first:\n  use_blueprint: {path: test.yaml}\nsecond:\n  sequence: []",
      "script",
    ).map((l) => l.id),
    ["script.first", "script.second"],
  );
  const list = `- action:
    - action: script.second
- actions:
    - service: script.turn_off
      data:
        entity_id: script.first
`;
  assert.deepEqual(
    scriptLinks(list, "automation").map((l) => l.id),
    ["script.second", "script.first"],
  );
  assert.deepEqual(scriptLinks(list, "template"), []);
});

test("ignore lookalikes, dynamic data, aliases, and ambiguous YAML", () => {
  const text = `variables:
  action: &name script.hidden
sequence:
  - action: *name
  - action: !secret script.hidden
  - service: "{{ 'script.hidden' }}"
  - action: script.reload
  - action: script.turn_on
    target:
      entity_id: !input script.hidden
  - action: notify.send_message
    data:
      action: script.hidden
      sequence:
        - action: script.hidden
  - action: script.first
    service: script.second
`;
  assert.deepEqual(scriptLinks(text, "script"), []);
  assert.deepEqual(
    scriptLinks("first: {sequence: []}\nfirst: {sequence: []}", "script"),
    [],
  );
  assert.deepEqual(scriptLinks("script: [", "script"), []);
});

test("line counter maps script keys and calls for other files", () => {
  const lines = new LineCounter();
  const [definition, call] = scriptLinks(
    "night:\n  sequence:\n    - action: script.start\n",
    "script",
    lines,
  );
  assert.deepEqual(lines.linePos(definition.start), { line: 1, col: 1 });
  assert.deepEqual(lines.linePos(call.start), { line: 3, col: 15 });
});
