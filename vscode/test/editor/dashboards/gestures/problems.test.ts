import assert from "node:assert/strict";
import test from "node:test";

import { gestureProblems } from "../../../../src/editor/dashboards/gestures/problems.ts";

function card(fields: string) {
  return `views: [{cards: [{type: button, tap_action: {${fields}}}]}]`;
}

test("fix only the literal action name, preserving YAML quotes and comments", () => {
  const text = `views:
  - title: 🌙
    sidebar:
      sections:
        - cards:
            - type: button
              icon_double_tap_action:
                action: 'navigtae' # keep
                navigation_path: /rooms`.replaceAll("\n", "\r\n");
  const problems = gestureProblems(text);
  assert.equal(problems.length, 1);
  const [{ start, end, replacement, code }] = problems;
  assert.equal(code, "dashboard.unknown_action");
  assert.equal(replacement, "navigate");
  const fixed = text.slice(0, start) + replacement + text.slice(end);
  assert.equal(fixed, text.replace("navigtae", "navigate"));
  assert.deepEqual(gestureProblems(fixed), []);
  const [unrelated] = gestureProblems(card("action: light.turn_on"));
  assert.equal(unrelated.code, "dashboard.unknown_action");
  assert.equal(unrelated.replacement, undefined);
});

test("missing gesture destinations point at the action and name the needed field", () => {
  for (const [action, field] of [
    ["navigate", "navigation_path"],
    ["url", "url_path"],
    ["perform-action", "perform_action"],
    ["call-service", "service"],
  ]) {
    for (const suffix of ["", ", " + field + ": null", ", " + field + ": ''"]) {
      const text = card("action: " + action + suffix);
      const issues = gestureProblems(text);
      assert.equal(issues.length, 1, text);
      const [issue] = issues;
      assert.equal(issue.code, "dashboard.missing_action_field");
      assert.equal(text.slice(issue.start, issue.end), action);
      assert.ok(issue.message.includes(field));
      assert.equal(issue.replacement, undefined);
    }
  }
});

test("recognize supported actions and the frontend's fallback for both service spellings", () => {
  for (const action of [
    "none",
    "more-info",
    "toggle",
    "assist",
    "fire-dom-event",
    "navigate, navigation_path: /rooms",
    "url, url_path: https://example.com",
    "perform-action, perform_action: light.turn_on",
    "perform-action, service: light.turn_on",
    "call-service, service: light.turn_on",
    "call-service, perform_action: light.turn_on",
  ]) {
    assert.deepEqual(gestureProblems(card("action: " + action)), [], action);
  }
});

test("skip indirect, generated or custom gestures and nested payload lookalikes", () => {
  for (const text of [
    card("action: !input gesture"),
    card("action: '{{ gesture }}'"),
    card("action: '[[[ return action ]]]'"),
    card("action: &value navigate"),
    card("action: navigate, <<: {navigation_path: /rooms}"),
    card("action: navigate, action: url"),
    card("action: navigate").replace("type: button", "type: custom:widget"),
    "strategy: {}\n" + card("action: navigate"),
    "views: [{strategy: {}, cards: [{tap_action: {action: navigate}}]}]",
    card(
      "action: perform-action, perform_action: notify.send_message, data: {tap_action: {action: navigate}}",
    ),
    card("action: nope").slice(0, -1),
  ])
    assert.deepEqual(gestureProblems(text), [], text);
});
