import assert from "node:assert/strict";
import test from "node:test";

import { cardFields } from "../../../../src/editor/dashboards/card-fields.ts";
import {
  coreLists,
  coreOptions,
} from "../../../../src/editor/dashboards/card-options/core.ts";

test("core scalar options belong to their cards and preserve YAML boolean values", () => {
  for (const [type, options] of Object.entries(coreOptions)) {
    const fields = cardFields(type);
    assert.ok(fields.type, type);
    assert.equal(options.color, undefined);
    for (const [field, values] of Object.entries(options)) {
      assert.ok(fields[field], type + "." + field);
      assert.equal(new Set(values).size, values.length);
      assert.ok(values.length);
      if (values.some((value) => typeof value === "boolean"))
        assert.deepEqual(values, [true, false]);
    }
  }
  assert.deepEqual(coreOptions.button.show_state, [true, false]);
  assert.deepEqual(coreOptions.tile.hide_state, [true, false]);
  assert.equal(coreOptions.tile.show_state, undefined);
  assert.deepEqual(coreOptions.area.camera_view, ["auto", "live"]);
  assert.deepEqual(coreOptions["weather-forecast"].forecast_type, [
    "daily",
    "hourly",
    "twice_daily",
  ]);
});

test("graph options distinguish history labels from statistics and list-only fields", () => {
  assert.deepEqual(coreOptions["history-graph"].label_position, [
    "side",
    "below",
  ]);
  const stats = coreOptions["statistics-graph"];
  assert.equal(stats.label_position, undefined);
  assert.ok(stats.chart_type.includes("line-stack"));
  assert.ok(stats.period.includes("5minute"));
  assert.deepEqual(stats.stat_types, [
    "min",
    "max",
    "mean",
    "sum",
    "state",
    "change",
  ]);
  assert.equal(coreOptions["alarm-panel"].states, undefined);
  assert.equal(coreOptions.area.sensor_classes, undefined);
  assert.equal(coreOptions.sensor.detail, undefined);
});

test("list options distinguish arming modes and area classes from scalar options", () => {
  assert.deepEqual(
    coreLists["statistics-graph"].stat_types,
    coreOptions["statistics-graph"].stat_types,
  );
  assert.deepEqual(
    coreLists.tile.state_content,
    coreOptions.tile.state_content,
  );
  assert.ok(coreLists["alarm-panel"].states.includes("arm_vacation"));
  assert.ok(!coreLists["alarm-panel"].states.includes("armed_home"));
  assert.ok(coreLists.area.alert_classes.includes("motion"));
  assert.ok(!coreLists.area.alert_classes.includes("unavailable"));
  assert.ok(coreLists.area.sensor_classes.includes("temperature"));
  assert.ok(!coreLists.area.sensor_classes.includes("motion"));
  assert.ok(!coreLists.area.sensor_classes.includes("timestamp"));
});

test("weather secondary information suggests current measurements", () => {
  const values = coreOptions["weather-forecast"].secondary_info_attribute;
  for (const key of [
    "humidity",
    "wind_speed",
    "apparent_temperature",
    "uv_index",
  ])
    assert.ok(values.includes(key), key);
  for (const key of ["extrema", "precipitation", "templow", "temperature_unit"])
    assert.ok(!values.includes(key), key);
  assert.equal(
    coreLists["weather-forecast"]?.secondary_info_attribute,
    undefined,
  );
});
