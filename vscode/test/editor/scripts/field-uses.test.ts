import assert from "node:assert/strict";
import test from "node:test";

import { scriptFieldUses } from "../../../src/editor/scripts/field-uses.ts";

test("field keys and scoped Jinja reads resolve to the same exact script ranges", () => {
  for (const quote of ["", "'", '"']) {
    const text = `# 🌙
fields:
  ${quote}room${quote}: {description: 'Private description'}
variables:
  label: "{{ room | upper }}"
sequence:
  - stop: "{{ room.name }} {{ other.room }} {{ 'room' }}"`.replaceAll(
      "\n",
      "\r\n",
    );
    const span = (start: number) => ({ start, end: start + 4 });
    const definition = span(text.indexOf("room"));
    const references = [
      span(text.indexOf("room |")),
      span(text.indexOf("room.name")),
    ];
    for (const { start } of [definition, ...references]) {
      assert.deepEqual(scriptFieldUses(text, start + 1), {
        name: "room",
        definition,
        references,
      });
    }
    assert.equal(
      scriptFieldUses(text, text.indexOf("other.room") + 6),
      undefined,
    );
    assert.equal(scriptFieldUses(text, text.lastIndexOf("room")), undefined);
  }
});

test("reject Jinja locals, response variables and sequence variables shadowing fields", () => {
  const text = `fields: {room: {}}
sequence:
  - stop: "{% set room = 1 %}{{ room }}"
  - if: []
    then:
      - variables: {room: "{{ room | lower }}"}
      - stop: "{{ room }}"
  - action: demo.read
    response_variable: room
  - stop: "{{ room }}"`;
  const start = text.indexOf("room | lower");
  for (const match of text.matchAll(/room/g)) {
    const uses = scriptFieldUses(text, match.index);
    if (match.index === text.indexOf("room") || match.index === start)
      assert.deepEqual(uses?.references, [{ start, end: start + 4 }]);
    else assert.equal(uses, undefined);
  }
});

test("unread fields are valid, malformed and ambiguous scripts are skipped", () => {
  const text = "fields: {room: {}}\nsequence: []";
  assert.deepEqual(scriptFieldUses(text, 9), {
    name: "room",
    definition: { start: 9, end: 13 },
    references: [],
  });
  for (const yaml of [
    "fields: {room: {}, room: {}}\nsequence: []",
    "fields: {room: {}}\nsequence: [",
    "fields: {room: !include foo.yaml}\nsequence: []",
    "fields: {room: &options {}}\nsequence: []",
    "fields: {room: {}}\nuse_blueprint: {}\nsequence: []",
    "fields: {room: {}}\nactions: []",
  ])
    assert.equal(scriptFieldUses(yaml, 9), undefined, yaml);
});
