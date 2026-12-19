import assert from "node:assert/strict";
import test from "node:test";
import { sections } from "../../../src/editor/configuration/sections.ts";
import {
  configurationVariables,
  variableAt,
  variableBindings,
  variableCard,
} from "../../../src/editor/variables/variable-references.ts";

test("a reassignment reads the earlier binding and owns subsequent references", () => {
  const text = `variables:
  time_out: 4
actions:
  - variables:
      time_out: "{{ time_out + 1 }}"
  - delay: "{{ time_out }}"
  - delay: "{{ time_out | int }}"`;
  const bindings = variableBindings(text, "automation");
  const [outer, inner] = bindings;
  assert.equal(outer.references.length, 1);
  assert.equal(inner.references.length, 2);
  assert.equal(
    variableAt(bindings, text.indexOf("time_out +"))?.binding,
    outer,
  );
  assert.equal(
    variableAt(bindings, text.lastIndexOf("time_out"))?.binding,
    inner,
  );
  for (const binding of bindings)
    for (const span of [binding.definition, ...binding.references])
      assert.equal(text.slice(span.start, span.end), "time_out");
});

test("script field metadata excludes defaults and respects branch scope", () => {
  const text = `fields:
  room:
    description: Room to light
    required: true
    selector: {area: {}}
    default: private_default
sequence:
  - if: []
    then:
      - variables: {room: kitchen}
      - stop: "{{ room }}"
    else:
      - stop: "{{ room }}"
  - stop: "{{ room }}"`;
  const [field, local] = variableBindings(text, "script");
  assert.deepEqual(variableCard(field, 2), {
    kind: "variable",
    title: "room",
    value: "Script field",
    description: "Room to light",
    id: "Required · area",
    location: "Line 2 · 2 references",
  });
  assert.equal(local.references[0].start, text.indexOf("room }}"));
  assert.equal(local.references.length, 1);
});

test("only real response uses count, not earlier steps, strings or attributes", () => {
  const text = `sequence:
  - stop: "{{ result }}"
  - action: weather.get_forecasts
    response_variable: 'result'
  - stop: >-
      {{ result.data }} {{ other.result }} {{ 'result' }}
  - stop: "{% set result = 3 %}{{ result }}"`;
  const [binding] = variableBindings(text, "script");
  assert.equal(binding.detail, "Action response");
  assert.equal(binding.references.length, 1);
  assert.equal(binding.references[0].start, text.indexOf("result.data"));
  assert.equal(
    variableAt([binding], text.indexOf("other.result") + 7),
    undefined,
  );
  assert.deepEqual(variableBindings(text, "dashboard"), []);
  assert.deepEqual(
    variableBindings(text + "\nuse_blueprint: {}", "script"),
    [],
  );
  assert.deepEqual(variableBindings(text + "\ninvalid: [", "script"), []);
});

test("package variable references stay within their automation or script", () => {
  const text = `# 👻
automation:
  - variables:
      room: kitchen
    actions:
      - delay: "{{ room }}"
  - variables:
      room: hallway
    actions:
      - delay: "{{ room }}"
script:
  lights:
    fields:
      room:
        description: !secret private_description
    sequence:
      - stop: "{{ room }}"
`.replaceAll("\n", "\r\n");
  const at = configurationVariables(sections(text, undefined));
  for (const match of text.matchAll(/room:/g)) {
    const definition = at(match.index)!;
    assert.equal(definition.binding.definition, definition.span);
    const start = text.indexOf("room }}", match.index);
    assert.deepEqual(definition.binding.references, [
      { start, end: start + 4 },
    ]);
    assert.equal(at(start)?.binding, definition.binding);
    assert.equal(definition.binding.description, undefined);
  }
  assert.equal(at(text.indexOf("private_description")), undefined);
});

test("tagged placeholders are not variable declarations or references", () => {
  const text = `evening:
  variables:
    result: !secret room
  sequence:
    - action: script.run
      response_variable: !input output
    - stop: !secret "{{ result }}"
      response_variable: !input result
    - stop: "{{ result }} {{ output }}"
`;
  const at = configurationVariables(sections(text, "script"));
  assert.equal(at(text.indexOf("output")), undefined);
  assert.equal(at(text.lastIndexOf("output")), undefined);
  assert.equal(at(text.indexOf("result }}")), undefined);
  assert.equal(at(text.lastIndexOf("result }}"))?.binding.references.length, 1);
});
