import assert from "node:assert/strict";
import test from "node:test";

import type { ValidationSection } from "../../../src/editor/configuration/sections.ts";
import { responseProblems } from "../../../src/editor/validation/response-values.ts";

function problemsIn(text: string, kind: ValidationSection["kind"]) {
  return responseProblems({ kind, text, start: 0, end: text.length });
}

test("locate invalid response names in nested actions and stops, including an omitted scalar", () => {
  const text = `alias: 🌙
actions:
  - choose:
      - conditions: []
        sequence:
          - action: weather.get_forecasts
            response_variable: false
          - service: script.greet
            response_variable: "  "
    default:
      - stop: Done
        response_variable: [a, b]
      - action: script.run
        response_variable:
      - stop: Done
        response_variable: ''
`.replaceAll("\n", "\r\n");
  const issues = problemsIn(text, "automation");
  assert.deepEqual(
    issues.map(({ code, start, end }) => [code, text.slice(start, end)]),
    [
      ["response.type", "false"],
      ["response.empty", '"  "'],
      ["response.type", "[a, b]"],
      ["response.type", "response_variable"],
      ["response.empty", "''"],
    ],
  );
});

test("reject responses on explicit error stops for Home Assistant boolean spellings", () => {
  for (const error of ["true", "1", "-2", "yes", "ON", '" enable "']) {
    const text = `sequence: {stop: Failed, error: ${error}, response_variable: result}`;
    const [issue, ...others] = problemsIn(text, "script");
    assert.equal(issue.code, "response.stop_error", error);
    assert.equal(text.slice(issue.start, issue.end), "response_variable");
    assert.deepEqual(others, []);
  }
  for (const error of [
    "false",
    "0",
    "off",
    "no",
    "disable",
    "null",
    "!input enabled",
    "'{{ failed }}'",
    "maybe",
  ]) {
    const text = `sequence: {stop: Done, error: ${error}, response_variable: result}`;
    assert.deepEqual(problemsIn(text, "script"), [], error);
  }
});

test("limit type checks to values resolved consistently in managed and local YAML", () => {
  const prefix = "sequence:\n  - action: script.run\n    response_variable: ";
  for (const value of [
    "true",
    "false",
    "null",
    "~",
    "0",
    "-12",
    "1.5",
    "{name: test}",
    "[]",
  ]) {
    const [issue] = problemsIn(prefix + value, "script");
    assert.equal(issue.code, "response.type", value);
  }
  for (const value of [
    "'true'",
    '"42"',
    "answer",
    "yes",
    "off",
    "1e3",
    "0o10",
    "08",
    "2026-01-01",
    "1:30",
    "'{{ answer }}'",
    "!secret value",
    "!input name",
    "!!str false",
    "&shared 123",
  ]) {
    assert.deepEqual(problemsIn(prefix + value, "script"), [], value);
  }
});

test("skip ambiguous owners, tags and action-shaped payloads without hiding safe siblings", () => {
  const text = `sequence:
  - action: script.run
    data: {response_variable: 1, sequence: [{stop: no, response_variable: 2}]}
  - action: !input action
    response_variable: 1
  - action: "{{ dynamic }}"
    response_variable: 2
  - action: script.run
    service: script.run
    response_variable: 3
  - stop: Bad
    action: script.run
    response_variable: 4
  - &shared
    action: script.run
    response_variable: 5
  - <<: *shared
    response_variable: 6
  - if: []
    then: &branch
      - stop: Bad
        response_variable: 7
  - stop: Done
    response_variable: 8
`;
  const result = problemsIn(text, "script");
  assert.deepEqual(
    result.map(({ start, end }) => text.slice(start, end)),
    ["8"],
  );
  assert.deepEqual(problemsIn(text, "automation"), []);
  assert.deepEqual(problemsIn(text, "dashboard"), []);
  assert.deepEqual(problemsIn("blueprint: {}\n" + text, "script"), []);
  assert.deepEqual(problemsIn(text + "    response_variable: 9", "script"), []);
});
