import assert from "node:assert/strict";
import test from "node:test";

import { utilityFields } from "../../../src/editor/dashboards/utility-fields.ts";

test("utility card help only describes card-specific top-level fields", () => {
  for (const fields of Object.values(utilityFields)) {
    for (const key of ["type", "visibility", "grid_options", "view_layout"]) {
      assert.equal(Object.hasOwn(fields, key), false);
    }
    for (const help of Object.values(fields)) assert.ok(help.trim());
  }
  assert.match(utilityFields.calendar.entities, /calendar/);
  assert.ok(utilityFields.calendar.add_event_style);
  assert.deepEqual(Object.keys(utilityFields.distribution).sort(), [
    "entities",
    "expand_legend",
    "title",
  ]);
});

test("clock and date share date formatting and have distinct size keys", () => {
  const { clock, date } = utilityFields;
  assert.ok(clock.date_format && date.date_format);
  assert.ok(clock.clock_size && clock.face_style && clock.seconds_motion);
  assert.ok(date.date_size);
  assert.equal(clock.date_size, undefined);
  assert.equal(date.clock_style, undefined);
});

test("alert and shortcut offer gestures with different label and color fields", () => {
  const { alert, shortcut } = utilityFields;
  assert.ok(alert.double_tap_action && shortcut.double_tap_action);
  assert.ok(alert.name && alert.alert_color && alert.clear_color);
  assert.ok(shortcut.label && shortcut.color);
  assert.equal(shortcut.entity, undefined);
  assert.equal(alert.color, undefined);
});

test("shopping list inherits to-do controls and chooses its own entity", () => {
  const { entity, ...options } = utilityFields["todo-list"];
  assert.ok(entity && options.due_date_period && options.item_tap_action);
  assert.deepEqual(utilityFields["shopping-list"], options);
  assert.deepEqual(Object.keys(utilityFields["timer-list"]).sort(), [
    "entity",
    "hide_create",
    "theme",
    "title",
  ]);
});
