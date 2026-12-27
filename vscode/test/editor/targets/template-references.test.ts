import assert from "node:assert/strict";
import test from "node:test";

import { templateEntityReferences } from "../../../src/editor/targets/template-references.ts";

test("locates just the ID in decoded calls through folding and escaped YAML quotes", () => {
  const text = String.raw`a: "{{ states(\"light.one\") }}"
b: '{{ is_state(''sensor.two'', ''light.no'') }}'
c: >-
  {% if is_state_attr(
    "switch.three", "sensor.no", "light.no") %}
  {{ state_attr('sensor.four', 'light.no') }}
  {% endif %}
d: | # {{ states('sensor.no') }}
  🌇 {{ expand('light.five', states('input_text.six'), 'light.seven') }}
`.replaceAll("\n", "\r\n");
  assert.deepEqual(
    templateEntityReferences(text),
    [
      "light.one",
      "sensor.two",
      "switch.three",
      "sensor.four",
      "light.five",
      "input_text.six",
      "light.seven",
    ].map((id) => {
      const start = text.indexOf(id);
      return { kind: "entity", id, start, end: start + id.length };
    }),
  );
});

test("skips strings, ambiguous helpers, computed IDs, filters, comments and raw blocks", () => {
  const text = String.raw`value: |
  {# {{ states('sensor.no') }} #}
  {% raw %}{{ states('sensor.no') }}{% endraw %}
  {{ "states('sensor.no')" }}
  {{ states('light.no' ~ suffix) }}
  {{ states('sensor.\x6eo') }}
  {{ area_name('light.no') }}
  {{ obj.states('light.no') }}
  {{ 'light.no' | is_state('light.no') }}
  {{ expand(['light.no'], prefix + 'light.no') }}
  {{ has_value("sensor.yes") }}
# {{ states('sensor.no') }}
`;
  assert.deepEqual(
    templateEntityReferences(text).map((ref) => ref.id),
    ["sensor.yes"],
  );
});

test("respects tags, anchor scopes, merges, mapping keys and shadowed Jinja names", () => {
  const text = `a: !secret "{{ states('light.no') }}"
b: &value "{{ states('light.no') }}"
c: *value
d: &block
  inner: "{{ states('light.no') }}"
e:
  <<: *block
  inner: "{{ states('light.no') }}"
"{{ states('light.no') }}": literal
f: "{% set states = other %}{{ states('light.no') }}"
g: "{{ states('light.yes') }}"
`;
  assert.deepEqual(
    templateEntityReferences(text).map((ref) => ref.id),
    ["light.yes"],
  );
});

test("declines broken YAML, incomplete calls and escaped IDs", () => {
  for (const text of [
    "a: \"{{ states('light.no') }}\"\nb: [",
    "a: \"{{ states('light.no') \"",
    String.raw`a: "{{ states('light.\x6eo') }}"`,
  ])
    assert.deepEqual(templateEntityReferences(text), []);
});

test("script field shadowing and descriptive text are outside rename scope", () => {
  const text = `alias: "{{ states('light.no') }}"
fields:
  states:
    description: "{{ is_state('light.no', 'on') }}"
sequence:
  - alias: "{{ is_state('light.no', 'on') }}"
    variables:
      first: "{{ states('light.no') }}"
      second: "{{ is_state('light.yes', 'on') }}"
`;
  assert.deepEqual(
    templateEntityReferences(text, "script").map((ref) => ref.id),
    ["light.yes"],
  );
});

test("a note is never rendered, and one in the data of an action is", () => {
  const text = `actions:
  - action: notify.phone
    note: "{{ states('light.no') }}"
    data:
      note: "{{ states('light.yes') }}"
`;
  assert.deepEqual(
    templateEntityReferences(text, "automation").map(({ id }) => id),
    ["light.yes"],
  );
});

test("a scene the script makes itself is marked in a template too", () => {
  const text = `sequence:
  - action: scene.create
    data: {scene_id: before}
  - wait_template: "{{ has_value('scene.before') and has_value('scene.other') }}"
`;
  assert.deepEqual(
    templateEntityReferences(text, "script").map(({ id, created }) => [
      id,
      created,
    ]),
    [
      ["scene.before", true],
      ["scene.other", undefined],
    ],
  );
});
