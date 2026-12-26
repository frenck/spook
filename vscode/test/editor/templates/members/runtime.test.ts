import assert from "node:assert/strict";
import test from "node:test";

import type { DocumentKind } from "../../../../src/editor/drafts/draft.ts";
import { runtimeMembers } from "../../../../src/editor/templates/members/runtime.ts";

function names(source: string, path: string, kind: DocumentKind = "script") {
  const offset = source.indexOf("⌖");
  const fields = runtimeMembers(
    source.replace("⌖", ""),
    offset,
    kind,
    path.split("."),
  );
  for (const field of fields) {
    assert.ok(field.detail && field.description);
    assert.ok(!field.description.includes("private_value"));
  }
  return fields.map((field) => field.name).sort();
}

const state = [
  "attributes",
  "context",
  "entity_id",
  "last_changed",
  "last_reported",
  "last_updated",
  "state",
];
const ids = ["id", "parent_id", "user_id"];
const wait = ["completed", "remaining"];
const loop = ["first", "index"];

test("this is a captured state in scripts, automation triggers and conditions", () => {
  for (const text of [
    'triggers: [{trigger: event, event_type: "{{ this.⌖ }}"}]',
    "conditions: ['{{ this.⌖ }}']",
    'variables: {room: "{{ this.⌖ }}"}',
  ]) {
    assert.deepEqual(names(text, "this", "automation"), state);
    assert.deepEqual(names(text, "this.context", "automation"), ids);
    assert.deepEqual(names(text, "context", "automation"), []);
  }
  const action = 'sequence:\n  - delay: "{{ this.⌖';
  assert.deepEqual(names(action, "this"), state);
  assert.deepEqual(names(action, "context"), [
    "id",
    "origin_event",
    "parent_id",
    "user_id",
  ]);
  for (const path of [
    "trigger",
    "this.attributes",
    "this.context.id",
    "context.id",
    "wait",
    "repeat",
  ])
    assert.deepEqual(names(action, path), []);
  assert.deepEqual(names(action, "this", "dashboard"), []);
  assert.deepEqual(names("use_blueprint: {}\n" + action, "this"), []);
  assert.deepEqual(names("description: '{{ this.⌖ }}'", "this"), []);
});

test("declared fields, sequence variables and action responses shadow runtime objects", () => {
  const text = `fields:
  this: {}
sequence:
  - wait_for_trigger: []
  - variables:
      context: private_value
  - action: example.fetch
    response_variable: wait
  - repeat:
      count: 2
      sequence:
        - variables: {repeat: private_value}
        - delay: "{{ ⌖ }}"`;
  for (const path of ["this", "this.context", "context", "wait", "repeat"])
    assert.deepEqual(names(text, path), []);
  const ordered = 'sequence:\n- variables:\n    this: "{{ this.⌖ }}"';
  assert.deepEqual(names(ordered, "this"), state);
});

test("only the latest visible wait supplies trigger data", () => {
  const text = `action:
  - wait_for_trigger:
      - platform: event
        event_type: private_value
  - wait_template: "{{ ready }}"
    enabled: false
  - if: "{{ check }}"
    then:
      - wait_template: "{{ ready }}"
      - delay: "{{ THEN }}"
    else:
      - parallel:
          - wait_template: "{{ ready }}"
          - sequence:
              - delay: "{{ ELSE }}"
  - wait_template: "{{ ready }}"
  - delay: "{{ END }}"`;
  const at = (key: string) =>
    names(text.replace(key, "⌖"), "wait", "automation");
  assert.deepEqual(at("private_value"), []);
  assert.deepEqual(at("THEN"), wait);
  assert.deepEqual(at("ELSE"), [...wait, "trigger"]);
  assert.deepEqual(at("END"), wait);
  assert.deepEqual(
    names(text.replace("ELSE", "⌖"), "wait.trigger", "automation"),
    [],
  );
});

test("nested loops use the innermost iteration and restore the outer loop", () => {
  const text = `sequence:
  - repeat:
      for_each: [private_value]
      sequence:
        - repeat:
            count: "{{ COUNT }}"
            sequence:
              - delay: "{{ INNER }}"
        - repeat:
            while: "{{ CHECK }}"
            sequence:
              - delay: "{{ BODY }}"
        - repeat:
            until: "{{ UNTIL }}"
            sequence: []
        - delay: "{{ OUTER }}"
  - delay: "{{ END }}"`.replaceAll("\n", "\r\n");
  const at = (key: string) => names(text.replace(key, "⌖"), "repeat");
  for (const key of ["COUNT", "OUTER"])
    assert.deepEqual(at(key), [...loop, "item", "last"]);
  assert.deepEqual(at("INNER"), [...loop, "last"]);
  for (const key of ["CHECK", "BODY", "UNTIL"]) assert.deepEqual(at(key), loop);
  assert.deepEqual(at("END"), []);
});
