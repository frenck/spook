import assert from "node:assert/strict";
import test from "node:test";

import { cardFields } from "../../../src/editor/dashboards/card-fields.ts";
import { cardTypes } from "../../../src/editor/dashboards/card-types.ts";

test("known card fields include contextual help and common layout keys", () => {
  for (const [type, keys] of Object.entries({
    tile: [
      "entity",
      "icon_double_tap_action",
      "features_position",
      "state_content",
    ],
    button: ["entity", "show_icon", "icon_height", "hold_action"],
    entity: ["entity", "attribute", "unit", "footer"],
    entities: ["entities", "header", "show_header_toggle"],
    markdown: ["content", "entity_id", "text_only", "double_tap_action"],
    conditional: ["card", "conditions"],
    "horizontal-stack": ["cards", "title"],
    "vertical-stack": ["cards", "title"],
    grid: ["cards", "columns", "square"],
    heading: ["heading", "heading_style", "badges", "tap_action"],
    area: ["area", "image_tap_action", "sensor_classes", "features"],
    picture: ["image", "image_entity", "alt_text"],
    iframe: ["url", "allow", "disable_sandbox"],
    gauge: [
      "entity",
      "attribute",
      "min",
      "max",
      "needle",
      "segments",
      "severity",
    ],
    thermostat: ["entity", "show_current_as_primary", "features"],
    light: ["entity", "icon", "hold_action", "double_tap_action"],
    sensor: ["entity", "graph", "detail", "limits", "hours_to_show"],
    "history-graph": [
      "entities",
      "hours_to_show",
      "label_position",
      "fit_y_data",
    ],
    "statistics-graph": [
      "entities",
      "stat_types",
      "period",
      "collection_key",
      "fit_y_data",
    ],
    "weather-forecast": [
      "entity",
      "show_current",
      "forecast_type",
      "round_temperature",
    ],
    "alarm-panel": ["entity", "states"],
    "media-control": ["entity", "name", "theme"],
  })) {
    const fields = cardFields(type);
    for (const key of [
      "type",
      "visibility",
      "grid_options",
      "view_layout",
      ...keys,
    ]) {
      assert.ok(fields[key]?.trim(), type + "." + key);
    }
  }
});

test("card options stay separate from row, badge and other card options", () => {
  assert.equal(cardFields("entities").entity, undefined);
  assert.equal(cardFields("button").action_name, undefined);
  assert.equal(cardFields("heading").state_content, undefined);
  assert.equal(cardFields("conditional").cards, undefined);
  assert.equal(cardFields("horizontal-stack").columns, undefined);
  assert.equal(cardFields("grid").tap_action, undefined);
  assert.equal(cardFields("thermostat").features_position, undefined);
  assert.equal(cardFields("gauge").from, undefined);
  assert.equal(cardFields("history-graph").stat_types, undefined);
  assert.equal(cardFields("statistics-graph").hours_to_show, undefined);
});

test("unrecognized cards get no inferred keys", () => {
  for (const type of ["custom:tile", "unknown", "toString", "__proto__"]) {
    assert.deepEqual(cardFields(type), {});
  }
});

test("every card offered by completion explains its type and visibility", () => {
  for (const name of Object.keys(cardTypes)) {
    const fields = cardFields(name);
    assert.ok(fields.type && fields.visibility, name);
  }
});
