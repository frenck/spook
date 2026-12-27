import assert from "node:assert/strict";
import test from "node:test";

import {
  blueprint,
  includedInputs,
  instance,
  instanceProblems,
  instances,
} from "../../../../src/editor/configuration/blueprints/inputs.ts";

const source = `blueprint:
  name: Hallway
  domain: automation
  input:
    lamp:
      name: Hall light
      description: Light to turn on
      selector:
        entity: {domain: light}
    options:
      name: Options
      input:
        "delay":
          default: 0
          selector: {number: {min: 0}}
        message:
        empty: {default: null}
actions:
  - action: light.turn_on
    target:
      entity_id: !input 'lamp'
  - delay: !input delay
  - action: !input wrong # !input empty
    data: {message: "!input message"}
`;

test("flatten sections and retain the exact ranges of references and declarations", () => {
  const result = blueprint(source)!;
  assert.equal(result.domain, "automation");
  assert.deepEqual(
    [...result.inputs.keys()],
    ["lamp", "delay", "message", "empty"],
  );
  const lamp = result.inputs.get("lamp")!;
  assert.equal(lamp.name, "Hall light");
  assert.equal(lamp.description, "Light to turn on");
  assert.equal(lamp.selector, "entity");
  assert.deepEqual(
    [...result.inputs.values()].map((input) => input.required),
    [true, false, true, false],
  );
  const delay = result.inputs.get("delay")!;
  assert.equal(source.slice(delay.start, delay.end), '"delay"');
  assert.deepEqual(
    result.refs.map(({ start, end, name }) => [source.slice(start, end), name]),
    [
      ["'lamp'", "lamp"],
      ["delay", "delay"],
      ["wrong", "wrong"],
    ],
  );
  assert.deepEqual(
    result.problems.map(({ start, end, message }) => [
      source.slice(start, end),
      message,
    ]),
    [
      ["wrong", "Unknown blueprint input."],
      ["message", "Unused blueprint input."],
      ["empty", "Unused blueprint input."],
    ],
  );
});

test("visibility conditions use inputs but Jinja variable names alone do not", () => {
  const text = `blueprint:
  domain: script
  input:
    enabled:
    example:
      visible: [{field: enabled, value: true}]
      input:
        title:
        extra: {visible: false}
sequence:
  - variables:
      text: "{{ title }}"
`;
  const result = blueprint(text)!;
  assert.deepEqual(
    result.problems.map((problem) => text.slice(problem.start, problem.end)),
    ["title", "extra"],
  );
  assert.deepEqual(
    [...result.inputs.values()].map((i) => i.required),
    [true, false, false],
  );
  assert.deepEqual(
    blueprint(text + "  - !include actions.yaml\n")?.problems,
    [],
  );
});

test("only explicit input values bind variables used by templates", () => {
  const text = `blueprint:
  domain: automation
  input:
    selected:
    unrelated:
    states:
    lamp:
    key_only:
variables:
  lamp: !input selected
  lookup:
    !input key_only: example
actions:
  - stop: "{{ states(lamp) ~ 'unrelated' }}"
`;
  const result = blueprint(text)!;
  assert.deepEqual(
    result.refs.map(({ name }) => name),
    ["selected"],
  );
  assert.deepEqual(
    result.problems.map(({ start, end }) => text.slice(start, end)),
    ["unrelated", "states", "lamp", "key_only"],
  );
});

test("keep empty input positions and report duplicate keys across sections", () => {
  const text = `blueprint:
  domain: script
  input:
    lamp:
    settings:
      input:
        lamp:
sequence:
  - action: !input `;
  const result = blueprint(text)!;
  assert.deepEqual(result.refs, [
    { name: "", start: text.length, end: text.length },
  ]);
  assert.match(result.problems[0].message, /Duplicate/);
});

test("missing required keys point at input and extra keys point at their names", () => {
  const text = `use_blueprint:
  path: "demo/hallway.yaml"
  input:
    message: !secret welcome
    extra: false
`;
  const item = instance(text)!;
  assert.equal(item.path, "demo/hallway.yaml");
  assert.deepEqual([...item.inputs.keys()], ["message", "extra"]);
  const issues = instanceProblems(item, blueprint(source)!);
  assert.deepEqual(
    issues.map((issue) => text.slice(issue.start, issue.end)),
    ["extra", "input"],
  );
  assert.match(issues[1].message, /lamp/);
  assert.deepEqual(instances(text), [item]);
  assert.ok(text.slice(item.inputStart, item.inputEnd).startsWith("message:"));
});

test("preserve absolute offsets in automation lists and script maps", () => {
  for (const [first, second] of [
    ["- ", "- "],
    ["first:\n  ", "second:\n  "],
  ]) {
    const text =
      first +
      "use_blueprint:\n    path: a.yaml\n    input: {one: 3}\n" +
      second +
      "use_blueprint:\n    path: b.yaml\n    input:\n";
    const rows = instances(text);
    assert.deepEqual(
      rows.map((row) => text.slice(row.start, row.end)),
      ["a.yaml", "b.yaml"],
    );
    assert.equal(
      text.slice(rows[1].bodyStart, rows[1].bodyEnd).trim(),
      "path: b.yaml\n    input:",
    );
    assert.equal(rows[1].inputStart, rows[1].inputEnd);
    assert.equal(instance(text), undefined);
  }
});

test("ignore malformed or indirect paths, aliases and unrelated nested data", () => {
  for (const path of [
    "../secret.yaml",
    "author/../../test.yaml",
    "/etc/test.yaml",
    "https://host/name.yaml",
    "!secret file",
    "test.yml",
    "'{{ dynamic }}.yaml'",
    "'a\\b.yaml'",
  ]) {
    assert.equal(instance("use_blueprint:\n  path: " + path), undefined);
  }
  assert.deepEqual(
    instances("actions:\n  - data: {use_blueprint: {path: a.yaml}}"),
    [],
  );
  assert.equal(
    blueprint("blueprint: {domain: script, input: {key: {}, key: {}}}"),
    undefined,
  );
  assert.equal(
    blueprint("blueprint:\n  domain: script\n  input: !include inputs.yaml"),
    undefined,
  );
  assert.equal(
    instance(
      "definitions: &inputs {key: hi}\nuse_blueprint: {path: one.yaml, input: *inputs}",
    ),
    undefined,
  );
});

test("identify the domain of instances in package wrappers", () => {
  const text = `automation morning:
  - use_blueprint: {path: home/alarm.yaml}
script:
  movie:
    use_blueprint: {path: home/movie.yaml}
template:
  - use_blueprint: {path: home/temperature.yaml}
`;
  assert.deepEqual(
    instances(text).map((row) => [row.domain, text.slice(row.start, row.end)]),
    [
      ["automation", "home/alarm.yaml"],
      ["script", "home/movie.yaml"],
      ["template", "home/temperature.yaml"],
    ],
  );
});

test("do not resolve references across YAML document boundaries", () => {
  assert.equal(blueprint(source + "---\nother: value\n"), undefined);
  assert.deepEqual(
    instances("use_blueprint: {path: abc.yaml}\n---\nother: value\n"),
    [],
  );
});

function localInput(selector: string) {
  return blueprint(`blueprint:
  domain: automation
  input:
    example:
      selector: ${selector}
`)!.inputs.get("example")!;
}

test("retain local selectors in the same shape as managed blueprint inputs", () => {
  const inputs = blueprint(source)!.inputs;
  assert.deepEqual(inputs.get("lamp")?.selectorConfig, {
    entity: { domain: "light" },
  });
  assert.deepEqual(inputs.get("delay")?.selectorConfig, { number: { min: 0 } });
  assert.deepEqual(localInput("\n        boolean:").selectorConfig, {
    boolean: {},
  });
  assert.deepEqual(localInput("{number: {min: -1.5, max: 0}}").selectorConfig, {
    number: { min: -1.5, max: 0 },
  });
  assert.deepEqual(
    localInput(`
        entity:
          filter:
            - domain: [sensor, binary_sensor]
              device_class: motion
            - integration: mqtt
          multiple: true
          exclude_entities: [sensor.kitchen]`).selectorConfig,
    {
      entity: {
        filter: [
          { domain: ["sensor", "binary_sensor"], device_class: "motion" },
          { integration: "mqtt" },
        ],
        multiple: true,
        exclude_entities: ["sensor.kitchen"],
      },
    },
  );
  assert.deepEqual(
    localInput(
      "{target: {entity: {domain: light}, device: [{integration: hue}]}}",
    ).selectorConfig,
    {
      target: { entity: { domain: "light" }, device: [{ integration: "hue" }] },
    },
  );
});

test("select options are homogeneous literal strings or labeled values", () => {
  assert.deepEqual(
    localInput(
      "{select: {options: ['on', 'off', '1', y], custom_value: false}}",
    ).selectorConfig,
    { select: { options: ["on", "off", "1", "y"], custom_value: false } },
  );
  assert.deepEqual(
    localInput(`
        select:
          options:
            - value: '01'
              label: First
          multiple: yes`).selectorConfig,
    { select: { options: [{ value: "01", label: "First" }], multiple: true } },
  );
  for (const options of [
    "[on, off]",
    "[1, 2]",
    "[{value: red}]",
    "[red, {value: blue, label: Blue}]",
    "[{value: red, label: Red, extra: other}]",
  ]) {
    const input = localInput(`{select: {options: ${options}}}`);
    assert.equal(input.selector, "select");
    assert.equal(input.selectorConfig, undefined, options);
  }
});

test("skip unsafe, oversized and unsupported configurations without discarding input names", () => {
  for (const selector of [
    "{text: {multiline: true}}",
    "{entity: {}, target: {}}",
    "{entity: {password: abc}}",
    "{entity: {filter: [{domain: light}, {domain: 1}]}}",
    "{entity: {domain: !secret domain}}",
    "{entity: {domain: !!str light}}",
    "{entity: {domain: '{{ something }}'}}",
    "{entity: {domain: *other}}",
    "&settings {boolean: {}}",
    "{target: {entity: {<<: {domain: light}}}}",
    "{number: {min: '0'}}",
    "{number: {min: 1, max: 0}}",
    "{number: {max: .inf}}",
    "{select: {options: [!input choice]}}",
    "{select: {options: [&first red, *first]}}",
    "{select: {options: [red], multiple: 'true'}}",
    `{select: {options: [${"a".repeat(257)}]}}`,
    `{select: {options: [${Array(257).fill("red").join(",")}]}}`,
    `{entity: {domain: ${" ".repeat(16384)}light}}`,
  ]) {
    const input = localInput(selector);
    assert.equal(input.name, "example");
    assert.equal(input.selectorConfig, undefined, selector.slice(0, 100));
  }
});

test("local input includes retain the blueprint path and absolute file range without missing fields", () => {
  const body =
    "use_blueprint:\n  path: demo/hallway.yaml\n  input: !include 'values.yaml' # 👻";
  assert.equal(instance(body), undefined);
  for (const [area, text] of [
    ["script:named", body],
    ["automation", "# 👻\r\n- " + body.replaceAll("\n", "\r\n  ")],
    ["package", "script:\n  run:\n    " + body.replaceAll("\n", "\n    ")],
    ["template", body.replace("'values.yaml'", "values.yaml")],
  ]) {
    const [item] = instances(text, undefined, area);
    assert.equal(item.path, "demo/hallway.yaml");
    assert.equal(item.inputInclude, text.indexOf("!include ") + 9);
    assert.equal(item.inputs.size, 0);
    assert.deepEqual(instanceProblems(item, blueprint(source)!), []);
  }
  for (const tag of [
    "!secret values",
    "!include_dir_named values",
    "!include",
    "!include {}",
  ])
    assert.deepEqual(
      instances(
        body.replace("!include 'values.yaml'", tag),
        undefined,
        "automation",
      ),
      [],
    );
});

test("standalone input mappings retain raw top-level keys without traversing values", () => {
  const text =
    "# 👻\r\nlamp: !secret light\r\n'message': {nested: value}\r\n\"delay\": 0";
  const inputs = includedInputs(text)!;
  assert.deepEqual(
    [...inputs].map(([name, { start, end }]) => [name, text.slice(start, end)]),
    [
      ["lamp", "lamp"],
      ["message", "'message'"],
      ["delay", '"delay"'],
    ],
  );
  assert.deepEqual(includedInputs("{}"), new Map());
  for (const invalid of [
    "",
    "scalar",
    "- lamp",
    "lamp: [",
    "lamp: x\nlamp: y",
    "lamp: x\n---\nnext: y",
    "!tag {lamp: x}",
    "!secret key: value",
    "<<: {lamp: x}",
    "key: &name lamp\n*name : value",
    "? [key]\n: value",
    "? |-\n  lamp\n: value",
  ])
    assert.equal(includedInputs(invalid), undefined, invalid);
});
