import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument } from "yaml";

import {
  configurationTemplateProblems,
  templateProblems,
} from "../../../../src/editor/configuration/authoring/template-problems.ts";

function problems(text: string) {
  const { contents, errors } = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
  });
  assert.deepEqual(errors, []);
  return templateProblems(contents).map(({ start, end, message }) => ({
    key: text.slice(start, end),
    message,
  }));
}

test("suggest fixes on the original keys without exposing values or repeating missing state warnings", () => {
  const text = `# 👻
- sensors:
    - state: 42
- sensor:
    - name: private
      "staet": 0
      unit_of_measurment: private
    - value_template: private
- binary_sensor:
    state: true
    state_class: measurement
`.replaceAll("\n", "\r\n");
  const results = problems(text);
  assert.deepEqual(
    results.map((r) => r.key),
    [
      "sensors",
      '"staet"',
      "unit_of_measurment",
      "value_template",
      "state_class",
    ],
  );
  for (const [index, key] of [
    "sensor",
    "state",
    "unit_of_measurement",
    "state",
  ].entries())
    assert.ok(results[index].message.includes("“" + key + "”"));
  assert.doesNotMatch(JSON.stringify(results), /private/);
});

test("check missing state and platform-specific restrictions at the entity level", () => {
  const issues = problems(`sensor:
  - name: Missing
  - state: 1
    state_class: measurement
    last_reset: "{{ now() }}"
binary_sensor:
  - state: true
    auto_off: 30
    conditions: []
switch:
  turn_on: []
  turn_off: []
  conditions: []
`);
  assert.deepEqual(
    issues.map((r) => r.key),
    ["name", "last_reset", "auto_off", "conditions", "conditions"],
  );
  assert.match(issues[0].message, /state/);
  assert.match(issues[1].message, /total/);
  assert.ok(issues.slice(2).every((r) => r.message.includes("triggers")));
});

test("detect incompatible template block settings, including legacy names", () => {
  const issues = problems(`- trigger: []
  triggers: []
  button: []
  action: []
- trigger_variables: {}
  actions: []
  sensor: wrong
- trigger: []
- wrong
`);
  assert.deepEqual(
    issues.map((r) => r.key),
    [
      "trigger",
      "triggers",
      "action",
      "trigger_variables",
      "actions",
      "wrong",
      "trigger",
      "wrong",
    ],
  );
  assert.match(issues[1].message, /buttons/);
  assert.match(issues[6].message, /entity/);
});

test("allow real template entities, opaque data, aliases, merges and includes", () => {
  assert.deepEqual(
    problems(`- trigger: !include triggers.yaml
  condition: []
  action: []
  variables: {state: 1, private: true}
  sensor:
    - &base
      state: "{{ value }}"
      last_reset: !input reset
      state_class: total
      attributes: {wrong: "{{ value }}"}
    - *base
    - <<: *base
      name: Copy
    - state: 1
      state_class: !secret class
      last_reset: "{{ now() }}"
  binary_sensor:
    state: true
    conditions: []
    auto_off: 1
    unit_of_measurement: units
- use_blueprint:
    path: example/demo.yaml
    input: {sensor: {wrong: example}}
- sensor: !include sensors.yaml
- !include more.yaml
- weather:
    condition_template: sunny
`),
    [],
  );
  assert.deepEqual(problems("!include_dir_merge_list templates"), []);
});

test("route template errors to their file offsets across includes and packages", () => {
  const block = "{triggers: !include triggers.yaml, sensor: {staet: 1}}";
  for (const [area, prefix] of [
    [
      "root",
      "homeassistant:\n  packages:\n    lights:\n      template kitchen: ",
    ],
    ["homeassistant", "packages:\n  lights:\n    template: "],
    ["packages", "lights:\n  template: "],
    ["package", "template kitchen: "],
    ["template", "- "],
  ]) {
    const source = "# 👻\r\n" + prefix + block;
    const issues = configurationTemplateProblems(
      parseDocument(source).contents,
      area,
    );
    assert.equal(issues.length, 1, area);
    assert.equal(source.slice(issues[0].start, issues[0].end), "staet", area);
  }
  for (const area of [
    undefined,
    "script",
    "dashboard",
    "automation",
    "packages",
  ])
    assert.deepEqual(
      configurationTemplateProblems(
        parseDocument("template: " + block).contents,
        area,
      ),
      [],
    );
});
