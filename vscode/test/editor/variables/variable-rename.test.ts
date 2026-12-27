import assert from "node:assert/strict";
import test from "node:test";

import type { DocumentKind } from "../../../src/editor/drafts/draft.ts";
import {
  planConfigurationRename,
  planVariableRename,
} from "../../../src/editor/variables/variable-rename.ts";
import { fakeDocument } from "../../document.ts";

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
    "off",
    "yes",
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

function source(text: string) {
  return fakeDocument(text);
}

test("configuration rename keeps CRLF, quoted keys and sibling automations intact", () => {
  const section = `- alias: Night 🌙
  variables:
    'room': kitchen # room
  actions:
    - stop: "{{ room }}"`.replaceAll("\n", "\r\n");
  const prefix = section + "\r\n";
  const text = prefix + section;
  const changes = planConfigurationRename(
    source(text),
    "automation",
    text.lastIndexOf("room"),
    "area_name",
  );
  assert.ok(changes);
  const updated = changes
    .reverse()
    .reduce(
      (source, edit) =>
        source.slice(0, edit.start) + edit.text + source.slice(edit.end),
      text,
    );
  assert.equal(
    updated,
    prefix +
      section
        .replace("'room'", "'area_name'")
        .replace("{{ room }}", "{{ area_name }}"),
  );
});

test("rename a script output in a package while unrelated includes remain opaque", () => {
  const text = `automation: !include automations.yaml
script:
  weather:
    sequence:
      - action: weather.get_forecasts
        response_variable: "forecast"
      - stop: Done
        response_variable: 'forecast'`;
  const start = text.indexOf('"forecast"') + 1;
  const end = text.lastIndexOf("forecast");
  assert.deepEqual(
    planConfigurationRename(source(text), undefined, end, "outlook"),
    [start, end].map((start) => ({ start, end: start + 8, text: "outlook" })),
  );
  assert.equal(
    planConfigurationRename(source(text), undefined, 0, "outlook"),
    undefined,
  );
});

test("local rename refuses indirect uses, shadowing, public fields, and collisions", () => {
  for (const extra of [
    "  - stop: !include message.yaml",
    '  - stop: "{{ area_name }}"',
    "  - stop: *message",
    "  - variables: {room: other}",
    '  - variables: {"{{ other }}": kitchen}',
    '  - stop: Done\n    response_variable: "{{ key }}"',
    '  - stop: "{% set room = 1 %}{{ room }}"',
  ]) {
    const text = `variables: {room: kitchen}
sequence:
${extra}`;
    assert.throws(
      () =>
        planConfigurationRename(
          source(text),
          "script",
          text.indexOf("room"),
          "area_name",
        ),
      Error,
      extra,
    );
  }
  for (const text of [
    "script: &scripts\n  hall:\n    variables: {room: kitchen}\n    sequence: []\nscript other: *scripts",
    "script:\n  hall:\n    fields: {room: {}}\n    sequence: []",
    "script:\n  hall:\n    variables: {room: kitchen}\n    fields: {area_name: {}}\n    sequence: []",
  ])
    assert.throws(() =>
      planConfigurationRename(
        source(text),
        undefined,
        text.indexOf("room"),
        "area_name",
      ),
    );
});
