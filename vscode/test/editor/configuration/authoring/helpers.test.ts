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
