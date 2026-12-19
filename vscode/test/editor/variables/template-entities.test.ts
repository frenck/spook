import assert from "node:assert/strict";
import test from "node:test";
import {
  templateEntityScope,
  templateEntityVariables,
} from "../../../src/editor/variables/template-entities.ts";

function scope(text: string, mark: string, area = "template") {
  const offset = text.indexOf(mark);
  assert.notEqual(offset, -1, mark);
  return templateEntityVariables(
    { version: 1, getText: () => text },
    area,
    offset,
  );
}

function names(text: string, mark: string, area = "template") {
  return scope(text, mark, area)
    ?.map((v) => v.name)
    .sort();
}

test("root template entities use only their own variables and the enclosing block", () => {
  const text = `# 🏠
template kitchen:
  - variables:
      common: private_string
      place: kitchen
    sensor:
      - variables:
          place: pantry
          label: "{{ place }}"
        state: >
          {{ label }}
        attributes:
          first: "{{ common }}"
          second: "{{ first }}"
      - state: "{{ place | upper }}"
  - sensor: {name: "{{ this.name }}"}`.replaceAll("\n", "\r\n");
  const values = scope(text, "label }}", "root");
  assert.deepEqual(values?.map((v) => v.name).sort(), [
    "common",
    "label",
    "place",
    "this",
  ]);
  const start = text.indexOf("place: pantry");
  assert.deepEqual(values?.find((v) => v.name === "place")?.definition, {
    start,
    end: start + 5,
  });
  assert.ok(!JSON.stringify(values).includes("private_string"));
  assert.deepEqual(names(text, "first }}", "root"), [
    "common",
    "label",
    "place",
    "this",
  ]);
  assert.deepEqual(names(text, "place | upper", "root"), [
    "common",
    "place",
    "this",
  ]);
  assert.deepEqual(names(text, "this.name", "root"), ["this"]);
});

test("triggered templates render block actions first and attributes in order", () => {
  const text = `- sensor:
    state: "{{ forecast }}"
    variables:
      first: "{{ readings }}"
      later: "{{ first }}"
    attributes:
      top: "{{ trigger }}"
      result: "{{ top }}"
  trigger_variables:
    setup: 2
  variables:
    readings: 1
  triggers:
    - trigger: event
      event_type: sample
      variables: {payload: 1}
  actions:
    - variables: {readings: 2}
    - service: weather.get_forecasts
      response_variable: forecast
    - enabled: false
      action: weather.get_forecasts
      response_variable: skipped
    - if: []
      then:
        - variables: {conditional: false}
    - wait_template: "{{ true }}"`;
  const base = [
    "context",
    "forecast",
    "payload",
    "readings",
    "setup",
    "trigger",
    "wait",
  ];
  const rendered = [...base, "first", "later", "this"].sort();
  assert.deepEqual(names(text, "readings }}"), base);
  assert.deepEqual(names(text, "first }}"), [...base, "first"].sort());
  assert.deepEqual(names(text, "forecast }}"), rendered);
  assert.deepEqual(names(text, "trigger }}"), rendered);
  assert.deepEqual(names(text, "top }}"), [...rendered, "top"].sort());
  const source = scope(text, "forecast }}");
  for (const name of ["readings", "payload", "forecast"]) {
    const start =
      name === "forecast" ? text.indexOf("forecast\n") : text.lastIndexOf(name);
    assert.deepEqual(source?.find((v) => v.name === name)?.definition, {
      start,
      end: start + name.length,
    });
  }
});

test("scope follows inline, named and merged package contexts and legacy action keys", () => {
  const body = `template:
  trigger:
    - platform: event
      variables: {only_first: 1}
    - platform: time
  action:
    action: weather.get_forecasts
    response_variable: result
  weather:
    temperature: "{{ test_value }}"
    attributes: "{{ metadata }}"`;
  const indent = (s: string) =>
    s
      .split("\n")
      .map((line) => "  " + line)
      .join("\n");
  const merged = "room:\n" + indent(body);
  const home = "packages:\n" + indent(merged);
  const root = "homeassistant:\n" + indent(home);
  for (const [area, text] of [
    ["package", body],
    ["packages", merged],
    ["homeassistant", home],
    ["root", root],
  ]) {
    for (const mark of ["test_value", "metadata"])
      assert.deepEqual(
        names(text, mark, area),
        ["context", "result", "this", "trigger"],
        area,
      );
  }
  assert.equal(scope(merged, "metadata", "package"), undefined);
  assert.equal(scope(body, "metadata", "fragment"), undefined);
  assert.equal(
    templateEntityVariables(
      { version: 1, getText: () => body },
      undefined,
      body.indexOf("metadata"),
    ),
    undefined,
  );
});

test("skip keys, tags, literals, action payloads and unrelated nested mappings", () => {
  const text = `- variables: {outer: "{{ block }}"}
  switch:
    unique_id: "{{ literal }}"
    state: "{{ current }}"
    attributes:
      attr_key: "{{ correct }}"
    turn_on:
      - action: test.start
        data:
          state: "{{ nested }}"
  sensor:
    invalid: "{{ unknown }}"
    unit_of_measurement: "{{ unit }}"
- sensor:
    state: !secret secret_value
- use_blueprint: {path: example.yaml, input: {sensor: {state: "{{ input }}"}}}`;
  for (const mark of [
    "block",
    "literal",
    "secret_value",
    "attr_key",
    "nested",
    "unknown",
    "unit }}",
    "input }}",
  ])
    assert.equal(scope(text, mark), undefined, mark);
  assert.deepEqual(names(text, "correct"), ["outer", "this"]);
});

test("state-based templates merge entity overrides before evaluating variables", () => {
  const text = `variables:
  shared: original
  second: original
sensor:
  variables:
    extra: "{{ shared }}"
    shared: "{{ second }}"
  state: "{{ extra }}"`;
  assert.deepEqual(names(text, "second }}"), ["this"]);
  assert.deepEqual(names(text, "shared }}"), ["second", "shared", "this"]);
  const start = text.lastIndexOf("shared:");
  assert.deepEqual(
    scope(text, "shared }}")?.find((v) => v.name === "shared")?.definition,
    { start, end: start + 6 },
  );
});

test("return the owning block in source coordinates for trigger member completion", () => {
  const text = `template:
  - triggers: [{trigger: state}]
    sensor: {state: "{{ first }}"}
  - triggers: [{trigger: event}]
    sensor: {state: "{{ second }}"}`;
  const doc = { version: 1, getText: () => text };
  const offset = text.indexOf("second");
  const active = templateEntityScope(doc, "root", offset);
  assert.equal(active?.block.range?.[0], text.lastIndexOf("triggers:"));
  assert.deepEqual(
    active?.variables,
    templateEntityVariables(doc, "root", offset),
  );
  assert.equal(
    templateEntityScope(doc, "root", text.indexOf("event")),
    undefined,
  );
});

test("template entities describe runtime responses until a local variable shadows one", () => {
  const text = `- triggers: [{trigger: event, event_type: sample}]
  actions:
    - service: weather.get_forecasts
      response_variable: forecast
  sensor:
    - state: "{{ forecast.today }}"
    - variables: {forecast: local}
      state: "{{ forecast.tomorrow }}"`;
  const response = scope(text, "forecast.today")?.find(
    (v) => v.name === "forecast",
  );
  assert.match(
    response?.description ?? "",
    /runtime after weather\.get_forecasts/,
  );
  const local = scope(text, "forecast.tomorrow")?.find(
    (v) => v.name === "forecast",
  );
  assert.equal(local?.detail, "Template entity variable");
  assert.equal(local?.description, undefined);
});
