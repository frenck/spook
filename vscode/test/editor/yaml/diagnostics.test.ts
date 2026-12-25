import assert from "node:assert/strict";
import test from "node:test";

import {
  diagnostics,
  isFieldError,
} from "../../../src/editor/yaml/diagnostics.ts";

test("parser errors have editor offsets and suppress unrelated structural errors", () => {
  const text = "alias: 👻\r\nalias: duplicate";
  const issues = diagnostics(text, "automation");
  assert.equal(issues.length, 1);
  assert.equal(issues[0].start, text.lastIndexOf("alias"));
  assert.match(issues[0].message, /unique/);
  for (const draft of ["", "sequence: [", "foo: !secret name", "- list"]) {
    const [issue] = diagnostics(draft, "script");
    assert.ok(issue && issue.start >= 0 && issue.end <= draft.length);
  }
});

test("flag unsafe scalars and aliases at their source", () => {
  const text = "views: [{id: &id 9007199254740993, other: *id, num: .inf}]";
  assert.deepEqual(
    diagnostics(text, "dashboard").map(({ start, end }) =>
      text.slice(start, end),
    ),
    ["9007199254740993", "*id", ".inf"],
  );
});

test("check managed sections without interpreting blueprint inputs or custom actions", () => {
  assert.deepEqual(
    diagnostics(
      "trigger: {platform: custom}\naction: {action: custom.play}",
      "automation",
    ),
    [],
  );
  assert.deepEqual(
    diagnostics(
      'triggers: []\nactions: []\nconditions: "{{ true }}"',
      "automation",
    ),
    [],
  );
  assert.deepEqual(diagnostics("sequence: null", "script"), []);
  for (const kind of ["script", "automation"] as const) {
    assert.deepEqual(
      diagnostics("use_blueprint: {path: demo.yaml, input: {id: 42}}", kind),
      [],
    );
    assert.match(
      diagnostics("id: 1\nuse_blueprint: {}", kind)[0].message,
      /top-level id/,
    );
  }
  assert.match(diagnostics("actions: []", "automation")[0].message, /triggers/);
  assert.match(diagnostics("alias: Test", "script")[0].message, /sequence/);
  const draft = "sequence:\n  - bad";
  const [issue] = diagnostics(draft, "script");
  assert.equal(draft.slice(issue.start, issue.end), "bad");
});

test("validate dashboard layout without assuming a custom card schema", () => {
  for (const text of [
    "id: x\nviews: [{cards: [{type: 'custom:weird', sequence: 42}]}]",
    "strategy: {type: 'custom:generated'}\nviews: []",
  ])
    assert.deepEqual(diagnostics(text, "dashboard"), []);
  for (const text of [
    "views: {}",
    "views: [1]",
    "strategy: {}",
    "strategy: {type: map}\nviews: [{}]",
    "title: Test",
  ])
    assert.equal(diagnostics(text, "dashboard").length, 1);
});

test("confirmed schema violations are errors, uncertain catalog and value hints stay warnings", () => {
  for (const code of [
    "action.required",
    "action.response_required",
    "action.response_unsupported",
    "trigger.required",
    "condition.required",
    "input.length",
    "action.field",
    "trigger.field",
    "condition.field",
    "action.conflict",
  ])
    assert.equal(isFieldError(code), true, code);
  for (const code of ["action.unknown", "input.value", undefined])
    assert.equal(isFieldError(code), false, code);
});

test("a mistake that still parses is told before anything else", () => {
  const text =
    "actions:\n  - action: light.turn_on\n    target:\n    area_id: hall\n";
  const [mistake, ...others] = diagnostics(text, "automation");
  assert.deepEqual(others, []);
  assert.equal(mistake.code, "yaml.syntax");
  assert.equal(mistake.start, text.indexOf("area_id"));
  assert.match(mistake.message, /It belongs under “target”/);
});
