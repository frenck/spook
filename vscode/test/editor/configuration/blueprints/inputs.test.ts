import assert from "node:assert/strict";
import test from "node:test";
import {
  blueprint,
  instance,
  instances,
  instanceProblems,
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

test("visibility conditions, templates and unresolved includes avoid misleading warnings", () => {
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
    ["extra"],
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

test("missing required keys point at the path and extra keys point at their names", () => {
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
    ["extra", '"demo/hallway.yaml"'],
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
