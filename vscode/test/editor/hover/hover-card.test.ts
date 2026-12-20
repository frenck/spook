import assert from "node:assert/strict";
import test from "node:test";
import { entityCatalog } from "../../../src/editor/home/entities.ts";
import {
  compact,
  referenceCard,
  targetCard,
} from "../../../src/editor/hover/hover-card.ts";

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

function liveCard(
  id: string,
  state: string,
  attributes: Record<string, unknown>,
) {
  const [entity] = entityCatalog([{ entity_id: id, state, attributes }]);
  return targetCard("entity", { id }, entity);
}

test("light cards distinguish the current level from stale off-state attributes", () => {
  const attributes = {
    brightness: 191,
    color_temp_kelvin: 2700,
    access_token: "private",
    entity_picture: "/api/image?token=private",
  };
  const card = liveCard("light.hall", "on", attributes);
  assert.deepEqual(card.facts, [
    { label: "Brightness", value: "75%" },
    { label: "Color temperature", value: "2700 K" },
  ]);
  assert.doesNotMatch(JSON.stringify(card), /private/);
  for (const state of ["off", "unavailable", "unknown"])
    assert.equal(liveCard("light.hall", state, attributes).facts, undefined);
  assert.equal(
    liveCard("light.hall", "on", { brightness: 256, color_temp_kelvin: -1 })
      .facts,
    undefined,
  );
});

test("climate cards show the mode separately from measured and target temperatures", () => {
  const card = liveCard("climate.hall", "heat", {
    current_temperature: 0,
    temperature: 18,
    current_humidity: 54,
    unit_of_measurement: "°C",
  });
  assert.equal(card.value, "heat");
  assert.deepEqual(card.facts, [
    { label: "Current", value: "0°C" },
    { label: "Target", value: "18°C" },
    { label: "Humidity", value: "54%" },
  ]);
  assert.equal(
    liveCard("climate.den", "auto", { temperature: 72 }).facts?.[0].value,
    "72°",
  );
});

test("cards display domain-specific measurements and trigger times", () => {
  assert.deepEqual(
    liveCard("cover.garage", "closed", { current_position: 0 }).facts,
    [{ label: "Position", value: "0% open" }],
  );
  assert.deepEqual(liveCard("fan.desk", "on", { percentage: 50 }).facts, [
    { label: "Speed", value: "50%" },
  ]);
  assert.equal(
    liveCard("automation.lights", "on", {
      last_triggered: "2025-03-01T10:00:00Z",
    }).facts?.[0].label,
    "Last triggered",
  );
  assert.equal(
    liveCard("script.hello", "off", { last_triggered: "yesterday" }).facts,
    undefined,
  );
  assert.equal(
    liveCard("sensor.power", "12", {
      percentage: 50,
      brightness: 191,
      device_class: "power",
    }).facts?.[0].value,
    "power",
  );
});

test("lights show supported modes separately from current measurements, including while off", () => {
  const attributes = {
    brightness: 255,
    color_temp_kelvin: 2700,
    supported_color_modes: ["color_temp", "xy", "xy"],
  };
  const supported = {
    label: "Supported modes",
    value: "Color temperature, XY",
  };
  assert.deepEqual(liveCard("light.hall", "off", attributes).facts, [
    supported,
  ]);
  assert.deepEqual(liveCard("light.hall", "on", attributes).facts, [
    { label: "Brightness", value: "100%" },
    { label: "Color temperature", value: "2700 K" },
    supported,
  ]);
  assert.equal(
    liveCard("light.hall", "unavailable", attributes).facts,
    undefined,
  );
  for (const mode of ["unknown", "private", null]) {
    const card = liveCard("light.hall", "off", {
      supported_color_modes: ["rgb", mode],
    });
    assert.equal(card.facts, undefined);
    assert.doesNotMatch(JSON.stringify(card), /private/);
  }
});
