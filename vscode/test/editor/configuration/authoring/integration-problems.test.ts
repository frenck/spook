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
  return integrationProblems(contents, area).map(
    ({ start, end, ...issue }) => ({
      at: text.slice(start, end),
      ...issue,
    }),
  );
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

test("HTTP server ports accept both limits and quoted decimal digits", () => {
  for (const port of [
    "1",
    "8123",
    "65535",
    "1.0",
    "'8123'",
    '"65535"',
    "' +08123 '",
  ])
    assert.deepEqual(problems(`http:\n  server_port: ${port}`), [], port);
});

test("leave YAML-dependent and dynamic server ports to Home Assistant", () => {
  for (const port of [
    "0100000",
    "8_123",
    "'8_123'",
    "1:30",
    "0x1fbb",
    "on",
    "!secret http_port",
    '"{{ port }}"',
    "&shared private",
  ])
    assert.deepEqual(problems(`http:\n  server_port: ${port}`), [], port);
});

test("point at invalid server ports without exposing the supplied value", () => {
  for (const port of [
    "-1",
    "0",
    "65536",
    "12.5",
    "true",
    "private",
    "'65536'",
    '"private"',
  ]) {
    const issues = problems(`http:\n  server_port: ${port} # keep`);
    assert.deepEqual(
      issues.map((issue) => issue.at),
      [port],
    );
    assert.match(issues[0].message, /port number between 1 and 65535/);
    assert.doesNotMatch(issues[0].message, /private/);
  }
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

test("offer a key-only replacement in the affected named command", () => {
  const issues = problems(`rest_command:
  door:
    urlx: !secret endpoint
    method: private
  garage:
    url: !secret other
`);
  assert.deepEqual(
    issues.map(({ at, replacement }) => [at, replacement]),
    [
      ["urlx", "url"],
      ["private", undefined],
    ],
  );
});

test("never offer a replacement for a quoted, tagged or competing key", () => {
  for (const source of [
    "'urlx': private",
    "!!str urlx: private",
    "urlx: private\nurl: other",
    "urlx: private\nurlz: other",
    "urlx: private\n'urlz': other",
  ]) {
    for (const issue of problems(source, "rest_command:named"))
      assert.equal(issue.replacement, undefined, source);
  }
});

test("an ambiguous key stays ambiguous when one candidate already exists", () => {
  for (const source of ["post: private", "post: private\nhost: localhost"]) {
    const issues = problems(source, "debugpy");
    assert.equal(issues[0].at, "post");
    assert.equal(issues[0].replacement, undefined);
  }
});

test("do not correct options through a merge at any ancestor", () => {
  for (const source of [
    "rest_command: {door: {<<: *defaults, urlx: private}}",
    "rest_command: {<<: *defaults, door: {urlx: private}}",
    "<<: *defaults\nrest_command: {door: {urlx: private}}",
    "homeassistant: {<<: *defaults, packages: {hall: {rest_command: {door: {urlx: private}}}}}",
    "homeassistant: {packages: {<<: *defaults, hall: {rest_command: {door: {urlx: private}}}}}",
    "homeassistant: {packages: {hall: {<<: *defaults, rest_command: {door: {urlx: private}}}}}",
  ])
    assert.deepEqual(problems("defaults: &defaults {}\n" + source), [], source);
});

test("a merged sibling does not block a safe correction", () => {
  const issues = problems(`defaults: &defaults {url: private}
rest_command:
  door: {<<: *defaults, urlx: private}
  garage: {urlx: private}
`);
  assert.deepEqual(
    issues.map((issue) => issue.replacement),
    ["url"],
  );
});

test("do not suggest migrating a typo to a deprecated setting", () => {
  const [issue] = problems("recorder:\n  purge_intervall: 1\n");
  assert.equal(issue.message, "Unknown recorder option.");
  assert.equal(issue.replacement, undefined);
});
