import assert from "node:assert/strict";
import test from "node:test";

import { entityUnderCursor } from "../../../src/editor/explore/entity-at.ts";

test("identify the literal at the cursor and ignore misleading action IDs and payloads", () => {
  const text = `    alias: 👻
    sequence:
      - action: light.turn_on # light.comment
        target:
          entity_id: ['light.hall', light.kitchen]
        data:
          message: light.other
      - action: script.welcome
      - action: script.turn_on
        target:
          entity_id: !secret light.hidden`;
  for (const id of ["light.hall", "light.kitchen", "script.welcome"])
    assert.equal(entityUnderCursor(text, text.indexOf(id) + 2, "script"), id);
  for (const id of [
    "light.turn_on",
    "light.comment",
    "light.other",
    "script.turn_on",
    "light.hidden",
  ])
    assert.equal(
      entityUnderCursor(text, text.indexOf(id) + 2, "script"),
      undefined,
    );
});

test("locate Jinja reads in original YAML coordinates across quotes and folded scalars", () => {
  const text = String.raw`a: '{{ states(''sensor.temp'') }}'
b: "{{ state_attr(\"sensor.hall\", \"sensor.not_entity\") }}"
c: >-
  {{ states.sensor.temp.state }}
  {{ is_state(entity_id='sensor.room', state='light.ignore') }}
  {{ states('sensor.dynamic' ~ day) }}
  {# {{ states('sensor.comment') }} #}
d: !secret sensor.hidden`.replaceAll("\n", "\r\n");
  for (const match of text.matchAll(/sensor\.(?:temp|hall|room)/g)) {
    assert.equal(entityUnderCursor(text, match.index), match[0]);
    assert.equal(
      entityUnderCursor(text, match.index + match[0].length),
      match[0],
    );
    assert.equal(entityUnderCursor(text, match.index - 1), undefined);
  }
  for (const id of [
    "sensor.not_entity",
    "light.ignore",
    "sensor.dynamic",
    "sensor.comment",
    "sensor.hidden",
  ])
    assert.equal(entityUnderCursor(text, text.indexOf(id) + 2), undefined);
});

test("reject malformed YAML and keep dashboards scoped to supported cards", () => {
  const text =
    "views:\n  - cards:\n      - type: tile\n        entity: light.hall\n      - type: custom:widget\n        entity: light.other";
  assert.equal(
    entityUnderCursor(text, text.indexOf("light.hall"), "dashboard"),
    "light.hall",
  );
  assert.equal(
    entityUnderCursor(text, text.indexOf("light.other"), "dashboard"),
    undefined,
  );
  assert.equal(
    entityUnderCursor(
      text + "\noops: [",
      text.indexOf("light.hall"),
      "dashboard",
    ),
    undefined,
  );
});
