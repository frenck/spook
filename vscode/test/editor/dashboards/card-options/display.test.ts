import assert from "node:assert/strict";
import test from "node:test";

import { displayOptions } from "../../../../src/editor/dashboards/card-options/display.ts";
import { displayFields } from "../../../../src/editor/dashboards/display-fields.ts";
import { utilityFields } from "../../../../src/editor/dashboards/utility-fields.ts";

test("literal suggestions only cover recognized top-level options", () => {
  const fields = { ...displayFields, ...utilityFields };
  for (const [type, options] of Object.entries(displayOptions)) {
    for (const [field, values] of Object.entries(options)) {
      assert.ok(fields[type]?.[field], type + "." + field);
      assert.ok(values.length);
      assert.equal(new Set(values).size, values.length);
      if (values.some((value) => typeof value === "boolean"))
        assert.deepEqual(values, [true, false]);
    }
  }
});

test("calendar and clock keep frontend spelling, case and string types", () => {
  const { calendar, clock, date } = displayOptions;
  assert.deepEqual(calendar.initial_view, [
    "dayGridMonth",
    "dayGridDay",
    "listWeek",
  ]);
  assert.ok(calendar.add_event_style.includes("on_top"));
  assert.deepEqual(clock.time_format, ["12", "24", "language", "system"]);
  assert.ok(clock.face_style.includes("numbers_upright"));
  assert.deepEqual(clock.date_format, [
    "short",
    "medium",
    "long",
    "full",
    "iso",
  ]);
  assert.deepEqual(date.date_format, clock.date_format);
  assert.equal(date.clock_style, undefined);
});

test("to-do controls are shared with shopping lists but not timers", () => {
  const todo = displayOptions["todo-list"];
  assert.ok(todo.display_order.includes("duedate_asc"));
  assert.deepEqual(todo.item_tap_action, ["edit", "toggle"]);
  assert.equal(todo.due_date_period, undefined);
  assert.deepEqual(displayOptions["shopping-list"], todo);
  assert.deepEqual(displayOptions["timer-list"], {
    hide_create: [true, false],
  });
});

test("picture options are scoped by card and nested statistic periods stay out", () => {
  assert.deepEqual(displayOptions["picture-elements"], {
    camera_view: ["auto", "live"],
  });
  assert.deepEqual(displayOptions["picture-glance"].fit_mode, [
    "cover",
    "contain",
    "fill",
  ]);
  assert.equal(displayOptions["picture-glance"].show_entity_picture, undefined);
  assert.deepEqual(displayOptions["picture-entity"].show_entity_picture, [
    true,
    false,
  ]);
  assert.deepEqual(displayOptions.statistic.period, ["energy_date_selection"]);
  assert.deepEqual(displayOptions.map.map_style, [
    "default",
    "colorful",
    "natural",
    "muted",
    "gray",
    "toner",
  ]);
});
