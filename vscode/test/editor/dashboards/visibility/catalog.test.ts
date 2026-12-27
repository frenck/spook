import assert from "node:assert/strict";
import test from "node:test";

import {
  conditionFields,
  conditionTypes,
} from "../../../../src/editor/dashboards/visibility/catalog.ts";

test("dashboard visibility exposes only the fields for each frontend check", () => {
  const keys = {
    state: ["entity", "attribute", "state", "state_not"],
    numeric_state: ["entity", "attribute", "above", "below"],
    screen: ["media_query"],
    user: ["users"],
    time: ["after", "before", "weekdays"],
    location: ["target", "match_mode", "away"],
    view_columns: ["min", "max"],
    and: ["conditions"],
    or: ["conditions"],
    not: ["conditions"],
  };
  assert.deepEqual(
    Object.keys(conditionTypes).sort(),
    Object.keys(keys).sort(),
  );
  for (const [type, names] of Object.entries(keys)) {
    assert.ok(conditionTypes[type].trim());
    const fields = conditionFields(type);
    assert.deepEqual(
      Object.keys(fields).sort(),
      ["condition", ...names].sort(),
    );
    assert.ok(Object.values(fields).every((help) => help.trim()));
  }
});

test("implicit state and unknown conditions keep separate scopes", () => {
  assert.deepEqual(conditionFields(undefined), conditionFields("state"));
  for (const type of ["trigger", "custom", "__proto__", "constructor"])
    assert.deepEqual(Object.keys(conditionFields(type)), ["condition"]);
});

test("hover guidance distinguishes frontend limits, identities and time settings", () => {
  assert.match(conditionFields("numeric_state").above, /strictly greater/);
  assert.match(conditionFields("view_columns").max, /at most/);
  assert.match(conditionFields("state").state_not, /instead of state/);
  assert.match(conditionFields("time").weekdays, /mon.*sun/);
  assert.match(conditionFields("location").match_mode, /any_zone.*active_zone/);
  assert.match(conditionFields("user").users, /user IDs/);
});
