import assert from "node:assert/strict";
import test from "node:test";
import { entityCatalog } from "../../../src/editor/home/entities.ts";
import {
  compact,
  referenceCard,
  targetCard,
} from "../../../src/editor/completion/hover-card.ts";

test("entity cards use the home's icon, value and limits without repeating the device name", () => {
  const [entity] = entityCatalog([
    {
      entity_id: "input_number.lux",
      state: "0",
      last_changed: "2026-01-02T03:04:05Z",
      attributes: {
        friendly_name: "Hallway",
        unit_of_measurement: "lx",
        min: 0,
        max: 100,
        step: 0.5,
        icon: "mdi:brightness-5",
      },
    },
  ]);
  const card = targetCard(
    "entity",
    { id: entity.id, detail: "Hallway · Upstairs" },
    entity,
  );
  assert.equal(card.title, "Hallway");
  assert.equal(card.value, "0 lx");
  assert.equal(card.icon, "mdi:brightness-5");
  assert.equal(card.limits, "0–100 lx · Step 0.5");
  assert.equal(card.location, "Upstairs");
  assert.equal(card.changed, "2026-01-02T03:04:05Z");
});

test("omit invalid icons, dates, ranges and units on unavailable states", () => {
  const [entity] = entityCatalog([
    {
      entity_id: "number.limit",
      state: "unavailable",
      last_changed: "invalid",
      attributes: {
        icon: "mdi:)(command:run)",
        min: 4,
        max: 1,
        unit_of_measurement: "%",
      },
    },
  ]);
  const card = targetCard(
    "entity",
    { id: entity.id, detail: entity.id },
    entity,
  );
  assert.equal(card.value, "unavailable");
  assert.equal(card.id, undefined);
  assert.equal(card.icon, undefined);
  assert.equal(card.changed, undefined);
  assert.equal(card.location, undefined);
  assert.equal(card.limits, undefined);
});

test("distinguish an inactive entity from a disabled device and a schema constraint", () => {
  assert.equal(
    targetCard("entity", { id: "sensor.old" }).value,
    "No current state",
  );
  assert.equal(
    targetCard("device", { id: "01", disabled: true }).value,
    "Disabled",
  );
  const field = referenceCard("field", "brightness_pct", {
    detail: "number 0–100",
  });
  assert.equal(field.title, "brightness_pct");
  assert.equal(field.value, "number 0–100");
  assert.equal(compact(" A\n 🌙B C", 4), "A 🌙…");
});
