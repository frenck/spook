import assert from "node:assert/strict";
import test from "node:test";

import {
  attributeOptions,
  entityOptions,
  hasEntityOptions,
} from "../../../src/editor/completion/entity-options.ts";
import { entityCatalog } from "../../../src/editor/home/entities.ts";

test("action values come from the matching target attribute and preserve device order", () => {
  for (const [action, field, key] of [
    ["light.turn_on", "effect", "effect_list"],
    ["light.toggle", "effect", "effect_list"],
    ["climate.set_hvac_mode", "hvac_mode", "hvac_modes"],
    ["climate.set_temperature", "hvac_mode", "hvac_modes"],
    ["climate.set_fan_mode", "fan_mode", "fan_modes"],
    ["climate.set_preset_mode", "preset_mode", "preset_modes"],
    ["climate.set_swing_mode", "swing_mode", "swing_modes"],
    [
      "climate.set_swing_horizontal_mode",
      "swing_horizontal_mode",
      "swing_horizontal_modes",
    ],
    ["fan.turn_on", "preset_mode", "preset_modes"],
    ["fan.set_preset_mode", "preset_mode", "preset_modes"],
    ["media_player.select_source", "source", "source_list"],
    ["media_player.select_sound_mode", "sound_mode", "sound_mode_list"],
    ["select.select_option", "option", "options"],
    ["input_select.select_option", "option", "options"],
  ]) {
    const [entity] = entityCatalog([
      {
        entity_id: action.split(".")[0] + ".hall",
        state: "off",
        attributes: {
          options: ["unrelated"],
          [key]: ["Zebra", "A's mode", "Zebra"],
        },
      },
    ]);
    assert.ok(hasEntityOptions(action, field), action);
    assert.deepEqual(
      entityOptions(action, field, entity),
      ["Zebra", "A's mode"],
      action,
    );
    assert.deepEqual(
      entityOptions(action, field, { ...entity, id: "sensor.other" }),
      [],
    );
    assert.deepEqual(
      entityOptions(action, field, { id: entity.id, state: "on" }),
      [],
    );
  }
});

test("no suggestions for lookalike actions or fields", () => {
  const [light] = entityCatalog([
    {
      entity_id: "light.hall",
      state: "on",
      attributes: { effect_list: ["Rainbow"] },
    },
  ]);
  for (const [action, field] of [
    ["light.turn_off", "effect"],
    ["light.turn_on", "brightness"],
    ["custom.turn_on", "effect"],
    ["light.turn_on", "effect_list"],
  ]) {
    assert.equal(hasEntityOptions(action, field), false);
    assert.deepEqual(entityOptions(action, field, light), []);
  }
});

test("template attribute comparisons use supported values for the same domain only", () => {
  const [light] = entityCatalog([
    {
      entity_id: "light.hall",
      state: "on",
      attributes: {
        supported_color_modes: ["rgb", "hs"],
        effect_list: ["rainbow"],
        source_list: ["private"],
      },
    },
  ]);
  assert.deepEqual(attributeOptions(light, "color_mode"), ["rgb", "hs"]);
  assert.deepEqual(attributeOptions(light, "effect"), ["rainbow"]);
  assert.deepEqual(attributeOptions(light, "source"), []);
});
