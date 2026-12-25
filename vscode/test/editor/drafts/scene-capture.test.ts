import assert from "node:assert/strict";
import test from "node:test";

import { parseDraft } from "../../../src/editor/drafts/draft.ts";
import {
  mergeScene,
  sceneStates,
} from "../../../src/editor/drafts/scene-capture.ts";
import { starter } from "../../../src/editor/drafts/starter.ts";

test("scene capture keeps only the active light color and switch states", () => {
  const states = sceneStates([
    {
      entity_id: "light.hall",
      state: "on",
      attributes: {
        brightness: 123,
        color_mode: "xy",
        xy_color: [0.3, 0.5],
        rgb_color: [12, 12, 12],
        private: "hidden",
      },
    },
    {
      entity_id: "light.study",
      state: "on",
      attributes: { color_mode: "color_temp", color_temp_kelvin: 3100 },
    },
    {
      entity_id: "light.cinema",
      state: "on",
      attributes: { color_mode: "rgbw", rgbw_color: [0, 2, 3, 255] },
    },
    {
      entity_id: "light.bad",
      state: "on",
      attributes: { color_mode: "hs", hs_color: [180, -1] },
    },
    { entity_id: "light.off", state: "off", attributes: { brightness: 123 } },
    {
      entity_id: "switch.office",
      state: "on",
      attributes: { brightness: 123 },
    },
    { entity_id: "switch.offline", state: "unavailable" },
    { entity_id: "sensor.button", state: "on" },
  ]);
  const text = mergeScene(starter("scene").text, states);
  assert.match(text, /entities:\n {2}light.hall:/);
  assert.deepEqual(parseDraft(text, "scene").entities, {
    "light.hall": {
      state: "on",
      brightness: 123,
      color_mode: "xy",
      xy_color: [0.3, 0.5],
    },
    "light.study": {
      state: "on",
      color_mode: "color_temp",
      color_temp_kelvin: 3100,
    },
    "light.cinema": {
      state: "on",
      color_mode: "rgbw",
      rgbw_color: [0, 2, 3, 255],
    },
    "light.bad": { state: "on" },
    "light.off": { state: "off" },
    "switch.office": { state: "on" },
  });
});
test("updating an existing scene preserves other members and comments and removes stale colors", () => {
  const states = sceneStates([{ entity_id: "light.hall", state: "off" }]);
  const text = mergeScene(
    "name: Evening\nentities:\n  light.hall: {state: on, brightness: 87}\n  switch.porch: off # keep\n",
    states,
  );
  assert.match(text, /# keep/);
  assert.deepEqual(parseDraft(text, "scene"), {
    name: "Evening",
    entities: { "light.hall": { state: "off" }, "switch.porch": "off" },
  });
  assert.throws(
    () => mergeScene("name: Evening\nentities: []", states),
    /entities mapping/,
  );
});

test("updating a scene keeps text of only spaces, tabs and line breaks", () => {
  const text = "name: |2+\n\n    \t\nentities: {}\n";
  const states = sceneStates([{ entity_id: "light.hall", state: "off" }]);
  assert.deepEqual(parseDraft(mergeScene(text, states), "scene"), {
    name: "\n  \t\n",
    entities: { "light.hall": { state: "off" } },
  });
});
