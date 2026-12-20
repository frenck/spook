import assert from "node:assert/strict";
import test from "node:test";
import { parseDocument } from "yaml";
import { integrationProblems } from "../../../../src/editor/configuration/authoring/integration-problems.ts";

function problems(text: string, area = "root") {
  const { contents, errors } = parseDocument(text, {
    stringKeys: true,
    logLevel: "error",
  });
  assert.deepEqual(errors, []);
  return integrationProblems(contents, area).map(({ start, end, message }) => ({
    at: text.slice(start, end),
    message,
  }));
}

test("recorder problems point at the literal without copying its contents", () => {
  const issues = problems(
    "# 👻\r\nrecorder:\r\n  auto_purge: nope\r\n  purge_keep_days: 'private' # data\r\n",
  );
  assert.deepEqual(
    issues.map((i) => i.at),
    ["nope", "'private'"],
  );
  assert.match(issues[0].message, /boolean/);
  assert.match(issues[1].message, /integer/);
  for (const { message } of issues)
    assert.doesNotMatch(message, /private|nope/);
});

test("allow boolean and integer coercions and leave dynamic values alone", () => {
  for (const [flag, days] of [
    ["' ENABLE '", "'14'"],
    ["Off", "1_000"],
    ["2", "1:30"],
    ["!secret flag", '"{{ days }}"'],
    ["&flag private", "*flag"],
    ["true", "!include days.yaml"],
  ])
    assert.deepEqual(
      problems(`recorder:\n  auto_purge: ${flag}\n  purge_keep_days: ${days}`),
      [],
    );
});

test("a missing URL belongs to one named command only", () => {
  const issues = problems(`rest_command:
  door:
    method: POST
  garage:
    url: !secret endpoint
  light: {}
  motion: !include motion.yaml
`);
  assert.deepEqual(
    issues.map((i) => i.at),
    ["method", "{}"],
  );
  for (const { message } of issues) assert.match(message, /url.*required/i);
});

test("closed command keys suggest the required spelling only once", () => {
  const issues = problems(
    "rest_command:\n  door:\n    'urlx': private",
    "package",
  );
  assert.deepEqual(
    issues.map((i) => i.at),
    ["'urlx'"],
  );
  assert.match(issues[0].message, /Did you mean “url”/);
  assert.doesNotMatch(issues[0].message, /urlx|private/);
});

test("do not infer missing keys across merges, aliases or dynamic keys", () => {
  assert.deepEqual(
    problems(`defaults: &defaults {url: private}
rest_command:
  merged:
    <<: *defaults
    method: post
  dynamic:
    "{{ option }}": private
  inherited: *defaults
  anchored: &example {method: post}
unrelated:
  recorder:
    auto_purge: private
`),
    [],
  );
});

test("check supported methods in a named include without showing rejected data", () => {
  const issues = problems(
    "url: !secret endpoint\nmethod: private",
    "rest_command:named",
  );
  assert.deepEqual(
    issues.map((i) => i.at),
    ["private"],
  );
  assert.match(issues[0].message, /method/);
  assert.doesNotMatch(issues[0].message, /private|endpoint/);
});

test("empty literal values highlight the key rather than a zero-width range", () => {
  const issues = problems("auto_purge: # comment", "recorder");
  assert.deepEqual(
    issues.map((i) => i.at),
    ["auto_purge"],
  );
});

test("the built-in platform catalog does not rule out custom integrations", () => {
  assert.deepEqual(
    problems("sensor:\n  - platform: my_custom_sensor\n    private: true"),
    [],
  );
});

test("package merges may provide a required option elsewhere", () => {
  const block = "rest_command:\n  porch:\n    method: POST";
  for (const area of ["package", "packages", "rest_command"])
    assert.deepEqual(
      problems(
        area === "packages"
          ? "porch: {rest_command: {porch: {method: POST}}}"
          : area === "rest_command"
            ? "porch: {method: POST}"
            : block,
        area,
      ),
      [],
    );
  assert.deepEqual(
    problems(
      "homeassistant:\n  packages: !include_dir_named packages\n" + block,
    ),
    [],
  );
});
