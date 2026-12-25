import assert from "node:assert/strict";
import test from "node:test";

import { entityCatalog } from "../../../src/editor/home/entities.ts";
import { stateSuggestions } from "../../../src/editor/home/state-suggestions.ts";

const data = { stateLabels: async () => () => undefined };

test("a climate entity offers HVAC modes, excluding unrelated presets and a guessed on state", async () => {
  const entities = entityCatalog([
    {
      entity_id: "climate.hall",
      state: "off",
      attributes: {
        hvac_modes: ["heat", "off", "cool"],
        preset_modes: ["away"],
      },
    },
  ]);
  assert.deepEqual(await stateSuggestions(data, entities), [
    { value: "off", detail: "Current state · Advertised option" },
    { value: "heat", detail: "Advertised option" },
    { value: "cool", detail: "Advertised option" },
  ]);
});

test("unknown lists and partial lists remain distinct from observed state", async () => {
  const entities = entityCatalog([
    { entity_id: "sensor.mode", state: "off" },
    {
      entity_id: "select.option",
      state: "day",
      attributes: { options: ["night", null] },
    },
  ]);
  assert.deepEqual(await stateSuggestions(data, entities), [
    { value: "day", detail: "Current state" },
    { value: "night", detail: "Advertised (partial list)" },
    { value: "off", detail: "Current state" },
  ]);
});

test("common machine values omit conflicting device class translations", async () => {
  const entities = [
    { id: "binary_sensor.door", state: "on" },
    { id: "binary_sensor.motion", state: "on" },
  ];
  const labels = {
    stateLabels:
      async () =>
      ({ id }: { id: string }, value: string) =>
        value === "on"
          ? id.endsWith("door")
            ? "Open"
            : "Detected"
          : undefined,
  };
  assert.deepEqual(await stateSuggestions(labels, entities), [
    { value: "on", detail: "Current state" },
    { value: "off", detail: "Binary state" },
  ]);
});
