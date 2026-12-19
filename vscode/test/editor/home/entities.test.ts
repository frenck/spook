import assert from "node:assert/strict";
import test from "node:test";
import {
  entityCatalog,
  isEntityField,
  targetDomains,
} from "../../../src/editor/home/entities.ts";

test("entity suggestions include live states, optional names and units in ID order", () => {
  assert.deepEqual(
    entityCatalog([
      {
        entity_id: "sensor.room",
        state: "0",
        attributes: { friendly_name: " Room ", unit_of_measurement: "°C" },
      },
      {
        entity_id: "light.desk",
        state: "unavailable",
        attributes: { friendly_name: " ", unit_of_measurement: false },
      },
      { entity_id: "custom_1.home", state: "" },
      { entity_id: "invalid", state: "on" },
      { entity_id: "input_number.lux", state: 12 },
      null,
    ]),
    [
      { id: "custom_1.home", state: "" },
      {
        id: "light.desk",
        state: "unavailable",
        attributeNames: ["friendly_name", "unit_of_measurement"],
      },
      {
        id: "sensor.room",
        state: "0",
        name: "Room",
        unit: "°C",
        attributeNames: ["friendly_name", "unit_of_measurement"],
      },
    ],
  );
  assert.deepEqual(entityCatalog({}), []);
});

test("action targets and selector fields have independent domain constraints", () => {
  const services = {
    custom: {
      copy: {
        target: {
          entity: [{ domain: "light" }, { domain: ["light", "switch"] }],
        },
        fields: {
          source: { selector: { entity: { filter: { domain: "sensor" } } } },
          helper: { selector: { entity: { domain: "input_number" } } },
          output: {
            selector: {
              entity: { filter: [{ domain: "fan" }, { domain: "cover" }] },
            },
          },
        },
      },
    },
  };
  assert.deepEqual(targetDomains(services, "custom.copy"), ["light", "switch"]);
  assert.deepEqual(targetDomains(services, "custom.copy", "source"), [
    "sensor",
  ]);
  assert.deepEqual(targetDomains(services, "custom.copy", "helper"), [
    "input_number",
  ]);
  assert.deepEqual(targetDomains(services, "custom.copy", "output"), [
    "fan",
    "cover",
  ]);
  assert.equal(targetDomains(services, "custom.copy", "missing"), undefined);
});

test("avoid guessing a domain for unrestricted or malformed alternatives", () => {
  for (const entity of [
    null,
    [],
    {},
    { domain: [] },
    { domain: ["light", 2] },
    [{ domain: "light" }, { integration: "hue" }],
  ]) {
    assert.equal(
      targetDomains(
        { light: { toggle: { target: { entity } } } },
        "light.toggle",
      ),
      undefined,
    );
  }
  assert.equal(targetDomains(null, "light.toggle"), undefined);
});

test("recognize unrestricted entity selectors separately from other fields", () => {
  const fields = {
    source: { selector: { entity: {} } },
    text: { selector: { text: {} } },
    destination: { selector: { entity: null } },
  };
  const services = { custom: { copy: { fields } } };
  assert.ok(isEntityField(services, "custom.copy", "source"));
  assert.ok(isEntityField(services, "custom.copy", "destination"));
  assert.equal(targetDomains(services, "custom.copy", "source"), undefined);
  assert.equal(isEntityField(services, "custom.copy", "text"), false);
  assert.equal(isEntityField(services, "custom.copy", "missing"), false);
});
