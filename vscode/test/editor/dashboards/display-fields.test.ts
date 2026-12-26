import assert from "node:assert/strict";
import test from "node:test";

import { displayFields } from "../../../src/editor/dashboards/display-fields.ts";

test("display cards expose direct settings with help and leave shared layout keys to the caller", () => {
  for (const [type, keys] of Object.entries({
    "entity-filter": [
      "entities",
      "conditions",
      "state_filter",
      "card",
      "show_empty",
    ],
    glance: ["entities", "columns", "color"],
    humidifier: ["entity", "show_current_as_primary", "features"],
    logbook: ["target", "hours_to_show", "state_filter", "name_detail"],
    map: [
      "show_all",
      "entities",
      "geo_location_sources",
      "map_style",
      "fit_zones",
    ],
    "picture-elements": ["elements", "dark_mode_image", "dark_mode_filter"],
    "picture-entity": ["entity", "show_entity_picture", "show_name"],
    "picture-glance": ["entities", "show_state", "fit_mode"],
    "plant-status": ["entity", "name", "theme"],
    statistic: ["entity", "period", "stat_type", "collection_key"],
  })) {
    const fields = displayFields[type];
    for (const key of keys) assert.ok(fields[key]?.trim(), type + "." + key);
    for (const key of ["type", "visibility", "grid_options", "view_layout"])
      assert.ok(!Object.hasOwn(fields, key), type + "." + key);
  }
  assert.equal(displayFields.glance.show_last_changed, undefined);
  assert.equal(displayFields.map.focus, undefined);
  assert.equal(displayFields.statistic.calendar, undefined);
});

test("picture cards distinguish background sources and element gestures", () => {
  for (const type of ["picture-elements", "picture-entity", "picture-glance"]) {
    const fields = displayFields[type];
    for (const key of [
      "camera_image",
      "camera_view",
      "image",
      "state_image",
      "entity",
      "state_filter",
      "aspect_ratio",
    ])
      assert.ok(fields[key], type + "." + key);
    assert.equal(Boolean(fields.image_entity), type !== "picture-entity");
    assert.equal(Boolean(fields.tap_action), type !== "picture-elements");
  }
});
