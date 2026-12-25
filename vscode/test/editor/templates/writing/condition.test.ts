import assert from "node:assert/strict";
import test from "node:test";

import {
  conditionRewrite,
  normalConditions,
} from "../../../../src/editor/templates/writing/condition.ts";

function rewrite(text: string) {
  const cursor = text.indexOf("template");
  const edit = conditionRewrite(text, "automation", cursor);
  return edit && text.slice(0, edit.start) + edit.text + text.slice(edit.end);
}

const list = (template: string, extra = "") =>
  `conditions:
  - condition: template
    value_template: "${template}"
${extra}actions: []
`;

test("checks of a state become state conditions", () => {
  assert.equal(
    rewrite(list("{{ is_state('light.a', 'on') and states('b.c') != 'x' }}")),
    `conditions:
  - condition: state
    entity_id: light.a
    state: "on"
  - condition: not
    conditions:
      - condition: state
        entity_id: b.c
        state: x
actions: []
`,
  );
});

test("comparisons become numeric conditions", () => {
  assert.deepEqual(normalConditions("{{ states('a.b')|float(0) > 25.5 }}"), [
    { condition: "numeric_state", entity_id: "a.b", above: 25.5 },
  ]);
  // Unavailable counts as zero here, and zero is below five.
  assert.equal(
    normalConditions("{{ states('a.b') | float(0) < 5 }}"),
    undefined,
  );
});

test("an alias and an or keep several conditions together", () => {
  const both = "{{ is_state('a.b', 'c') and is_state('d.e', ['f', 'g']) }}";
  assert.match(
    rewrite(list(both, "    alias: Both\n"))!,
    /- alias: Both\n {4}condition: and\n {4}conditions:\n {6}- condition: state/,
  );
  const or = `conditions:
  - or:
      - condition: template
        value_template: "${both}"
`;
  assert.match(rewrite(or)!, /- or:\n {6}- condition: and\n/);
});

test("a template that says more stays a template", () => {
  for (const template of [
    "{{ is_state('a.b', 'c') or is_state('d.e', 'f') }}",
    "{{ states('a.b') | float >= 5 }}",
    "{{ states('a.b') | int > 5 }}",
    "{{ is_state('a.b', name) }}",
    "{{ is_state('a.b', 'c') }} yes",
    "{{ now().hour > 5 }}",
  ])
    assert.equal(normalConditions(template), undefined, template);
  assert.equal(
    rewrite(list("{{ is_state('a.b', 'c') }}", "    # Why\n    alias: x\n")),
    undefined,
  );
});

test("a note stays with the condition", () => {
  assert.equal(
    rewrite(
      list("{{ is_state('light.a', 'on') }}", "    note: Only when lit\n"),
    ),
    `conditions:
  - note: Only when lit
    condition: state
    entity_id: light.a
    state: "on"
actions: []
`,
  );
});
