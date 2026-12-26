import assert from "node:assert/strict";
import test from "node:test";

import {
  gestureAction,
  gestureActions,
  gestureDocs,
  gestureFields,
} from "../../../../src/editor/dashboards/gestures/catalog.ts";

test("only documented gesture actions are suggested", () => {
  assert.equal(gestureDocs, "/dashboards/actions/");
  assert.deepEqual(gestureActions.map(({ key }) => key).sort(), [
    "assist",
    "more-info",
    "navigate",
    "none",
    "perform-action",
    "toggle",
    "url",
  ]);
  for (const action of gestureActions)
    assert.equal(gestureAction(action.key), action);
  for (const key of ["call-service", "fire-dom-event"])
    assert.equal(gestureAction(key)?.key, key);
  assert.equal(gestureAction("constructor"), undefined);
  assert.equal(gestureAction("navigte"), undefined);
});

test("each gesture offers only the relevant YAML fields with help", () => {
  function keys(action?: string) {
    const fields = gestureFields(action);
    for (const field of fields) {
      assert.ok(field.title.trim());
      assert.ok(field.description.trim());
    }
    return fields.map(({ key }) => key).sort();
  }
  assert.deepEqual(keys(), ["action", "confirmation"]);
  assert.deepEqual(keys("none"), ["action"]);
  assert.deepEqual(keys("toggle"), keys());
  assert.deepEqual(keys("more-info"), ["action", "confirmation", "entity"]);
  assert.deepEqual(keys("navigate"), [
    "action",
    "confirmation",
    "navigation_path",
    "navigation_replace",
  ]);
  assert.deepEqual(keys("url"), ["action", "confirmation", "url_path"]);
  assert.deepEqual(keys("assist"), [
    "action",
    "confirmation",
    "pipeline_id",
    "start_listening",
  ]);
  assert.deepEqual(keys("perform-action"), [
    "action",
    "confirmation",
    "data",
    "perform_action",
    "target",
  ]);
  assert.deepEqual(keys("call-service"), [
    "action",
    "confirmation",
    "service",
    "service_data",
    "target",
  ]);
});
