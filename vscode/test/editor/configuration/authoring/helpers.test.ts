import assert from "node:assert/strict";
import test from "node:test";

import { parseDocument } from "yaml";

import { helpers } from "../../../../src/editor/configuration/authoring/helpers.ts";

function analyze(domain: string, text: string, named?: string) {
  const node = parseDocument(text, { logLevel: "silent" }).contents;
  return helpers({ domain, text, node, named });
}

test("helper fields and names preserve offsets inside configuration.yaml", () => {
  const text =
    "# 👻\ninput_number:\n  speed:\n    name: Speed\n    min: 5\n    max: 3\n    ";
  const node = parseDocument(text).get("input_number", true);
  const result = helpers({ domain: "input_number", text, node });
  assert.equal(result.symbols[0].label, "input_number.speed");
  assert.equal(result.symbols[0].detail, "Speed");
  assert.deepEqual(
    result.fields.map(({ start, end }) => text.slice(start, end)),
    ["name", "min", "max"],
  );
  const [{ start, end }] = result.issues;
  assert.equal(text.slice(start, end), "3");
  const suggestions = result.suggestions(text.length);
  assert.ok(
    suggestions.some((item) => item.key === "step" && item.description),
  );
  assert.ok(!suggestions.some((item) => item.key === "min"));
  assert.deepEqual(result.suggestions(text.indexOf("Speed")), []);
});

test("completion respects empty helpers, group lists and named includes", () => {
  const text = "one:\n  \ntwo:\n  entities:\n    - light.one\n    ";
  const result = analyze("group", text);
  assert.ok(
    result
      .suggestions(text.indexOf("  ") + 2)
      .some((item) => item.key === "all"),
  );
  assert.deepEqual(result.suggestions(text.length), []);
  assert.ok(
    analyze("timer", "", "tea")
      .suggestions(0)
      .some((item) => item.key === "duration"),
  );
  const timer = analyze("timer", "duration: '00:01:00'\n", "tea");
  assert.equal(timer.symbols[0].label, "timer.tea");
  assert.ok(
    timer
      .suggestions("duration: '00:01:00'\n".length)
      .some((item) => item.key === "restore"),
  );
});

test("compare literal bounds according to the helper type", () => {
  const issues = (domain: string, body: string) =>
    analyze(domain, body, "test").issues.length;
  assert.equal(issues("input_number", "min: 1\nmax: 1\nstep: 0"), 2);
  assert.equal(issues("input_number", "min: 1\nmax: 2\ninitial: 3"), 1);
  assert.equal(
    issues("input_number", "min: 1\nmax: 2\ninitial: !secret level"),
    0,
  );
  assert.equal(issues("input_text", "min: 1\nmax: 1\ninitial: 👻"), 0);
  assert.equal(issues("input_text", "max: 256"), 1);
  assert.equal(issues("counter", "minimum: 3\nmaximum: 2"), 1);
  assert.equal(
    issues("input_select", "options: [red, blue]\ninitial: pink"),
    1,
  );
  assert.equal(
    issues("input_select", "options: [red, !secret color]\ninitial: pink"),
    0,
  );
});

test("timer duration completes only unused units and explains whole-second storage", () => {
  for (const text of ["tea:\n  duration:\n    ", "tea:\n  duration:\n    mi"]) {
    assert.deepEqual(
      analyze("timer", text)
        .suggestions(text.length)
        .map(({ key }) => key),
      ["days", "hours", "minutes", "seconds", "milliseconds"],
    );
  }
  const text = "duration:\r\n  minutes: 3\r\n  milliseconds: 500\r\n  ";
  const timer = analyze("timer", text, "tea");
  assert.deepEqual(
    timer.suggestions(text.length).map(({ key }) => key),
    ["days", "hours", "seconds"],
  );
  const field = timer.fields.find(({ label }) => label === "milliseconds")!;
  assert.equal(text.slice(field.start, field.end), "milliseconds");
  assert.match(field.description, /whole seconds/);
  assert.deepEqual(timer.suggestions(text.indexOf("500")), []);
  assert.equal(analyze("timer", "tea: {duration: {}}").issues.length, 1);
  assert.deepEqual(
    analyze("timer", "tea: {duration: !include time.yaml}").issues,
    [],
  );
});

test("groups allow shorthand, comma-separated strings and one entity per list item", () => {
  const text = `inside: light.hall, LIGHT.KITCHEN
outside: [light.porch, light.garden]
other:
  entities: light.bath, light.desk
  all: true
empty:
  entities:
`;
  const result = analyze("group", text);
  assert.deepEqual(result.issues, []);
  for (const label of ["group.inside", "group.outside", "entities"]) {
    const field = result.fields.find((item) => item.label === label)!;
    assert.equal(
      text.slice(field.start, field.end),
      label.replace("group.", ""),
    );
    assert.match(field.description, /comma-separated/);
  }
  const broken = `inside:
  view: true
  entities:
    - light.one
    - light.two, light.three
    - !secret hidden
    - "{{ dynamic }}"
outside: light.garden, invalid
`;
  const { issues } = analyze("group", broken);
  assert.deepEqual(
    issues.map(({ start, end }) => broken.slice(start, end)),
    ["view", "light.two, light.three", "light.garden, invalid"],
  );
  assert.deepEqual(
    analyze("group", "entities: !include members.yaml", "lights").issues,
    [],
  );
});

test("literal helper settings respect each helper schema and skip unknown values", () => {
  for (const [domain, invalid, valid] of [
    ["input_text", "mode: slider", "mode: password"],
    ["input_number", "mode: password", "mode: box"],
    ["input_datetime", "has_time: false", "has_time: false\nhas_date: true"],
    [
      "input_datetime",
      "has_date: false\nhas_time: false",
      "has_date: !secret calendar\nhas_time: false",
    ],
    ["input_select", "options: []", "options: !include colors.yaml"],
  ]) {
    assert.equal(analyze(domain, invalid, "test").issues.length, 1, invalid);
    assert.deepEqual(analyze(domain, valid, "test").issues, [], valid);
  }
});
