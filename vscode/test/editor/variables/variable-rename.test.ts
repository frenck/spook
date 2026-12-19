import assert from "node:assert/strict";
import test from "node:test";
import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";
import { planVariableRename } from "../../../src/editor/variables/variable-rename.ts";

function rename(
  text: string,
  kind: DocumentKind,
  offset: number,
  name: string,
) {
  return planVariableRename(text, kind, offset, name)
    .sort((a, b) => b.start - a.start)
    .reduce(
      (s, edit) => s.slice(0, edit.start) + edit.text + s.slice(edit.end),
      text,
    );
}

test("rename from a nested reference preserves the quoted key and YAML layout", () => {
  const text = `alias: Hallway 🌙
variables:
  'timeout': 30 # seconds
  extra: "{{ timeout + 1 }}"
actions:
  - if: []
    then:
      - delay: "{{ timeout | int }}"`.replaceAll("\n", "\r\n");
  assert.equal(
    rename(text, "automation", text.lastIndexOf("timeout") + 2, "duration"),
    text.replaceAll("timeout", "duration"),
  );
});

test("rename a quoted action response and reads of its attributes", () => {
  const text = `sequence:
  - action: weather.get_forecasts
    response_variable: "forecast_data"
  - stop: >-
      {{ forecast_data.items() | list }}`;
  assert.equal(
    rename(text, "script", text.indexOf("forecast_data"), "outlook"),
    text.replaceAll("forecast_data", "outlook"),
  );
});

test("reject script inputs, repeated declarations and local Jinja bindings", () => {
  for (const text of [
    `fields: {room: {}}
sequence:
  - stop: "{{ room }}"`,
    `variables: {room: kitchen}
sequence:
  - variables: {room: hall}
  - stop: "{{ room }}"`,
    `variables: {room: kitchen}
sequence:
  - stop: "{% set room = 'hall' %}{{ room }}"`,
  ])
    assert.throws(() =>
      planVariableRename(text, "script", text.indexOf("room"), "area_name"),
    );
});

test("reject collisions, reserved names and invalid identifiers", () => {
  const text = `variables: {room: kitchen, other: hall}
actions:
  - stop: "{{ room }}"`;
  for (const name of [
    "other",
    "trigger",
    "this",
    "if",
    "true",
    "",
    "2nd",
    "a-b",
    "a.b",
    "a b",
  ])
    assert.throws(
      () => planVariableRename(text, "automation", text.indexOf("room"), name),
      Error,
      name,
    );
});

test("returning a result renames only the stop output and real reads", () => {
  const text = `sequence:
  - action: weather.get_forecasts
    response_variable: result
  - stop: "{{ result.result }} {{ 'result' }}"
    response_variable: 'result'`;
  assert.equal(
    rename(text, "script", text.lastIndexOf("result"), "forecast"),
    `sequence:
  - action: weather.get_forecasts
    response_variable: forecast
  - stop: "{{ forecast.result }} {{ 'result' }}"
    response_variable: 'forecast'`,
  );
});

test("refuse to capture an external name or leave a stale reference", () => {
  for (const extra of [
    '  - delay: "{{ seconds | default(1) }}"',
    '  - delay: "{{ seconds() }}"',
    '  - stop: "{% set seconds = 1 %}{{ duration }}"',
    '  - delay: "{{ dur\\u0061tion }}"',
    "  - stop: done\n    response_variable: seconds",
    "  - delay: *cached",
  ]) {
    const text = `variables:
  duration: &cached 3
sequence:
  - delay: "{{ duration }}"
${extra}`;
    assert.throws(() =>
      planVariableRename(text, "script", text.indexOf("duration"), "seconds"),
    );
  }
});
