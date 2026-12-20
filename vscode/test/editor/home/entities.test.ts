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

test("only retain known measurements and show an update distinct from the state change", () => {
  const changed = "2026-03-04T11:00:00+01:00";
  const updated = "2026-03-04T10:03:00Z";
  const [light, sensor] = entityCatalog([
    {
      entity_id: "light.hall",
      state: "on",
      last_changed: changed,
      last_updated: updated,
      attributes: {
        brightness: 0,
        color_temp_kelvin: Infinity,
        latitude: 52,
        access_token: "private",
      },
    },
    {
      entity_id: "sensor.room",
      state: "21",
      last_changed: changed,
      last_updated: "2026-03-04T10:00:00Z",
      attributes: {
        device_class: "[link](command:run)",
        media_title: "private",
      },
    },
  ]);
  assert.equal(light.changed, changed);
  assert.equal(light.updated, updated);
  assert.deepEqual(light.reading, {
    domain: "light",
    brightness: 0,
    kelvin: undefined,
  });
  assert.equal(sensor.updated, undefined);
  assert.equal(sensor.deviceClass, undefined);
  assert.doesNotMatch(JSON.stringify([light, sensor]), /private/);
});

test("feature masks preserve zero and high bits without coercing malformed attributes", () => {
  for (const mask of [0, 2 ** 40 + 1, -1, 1.5, 2 ** 53, Infinity, "3", null]) {
    const [entity] = entityCatalog([
      {
        entity_id: "cover.window",
        state: "open",
        attributes: { supported_features: mask },
      },
    ]);
    assert.equal(
      entity.supportedFeatures,
      mask === 0 || mask === 2 ** 40 + 1 ? mask : undefined,
    );
  }
});

test("retain only bounded literal choices for the entity's domain", () => {
  const [fan, select] = entityCatalog([
    {
      entity_id: "fan.hall",
      state: "off",
      attributes: {
        source_list: ["private source"],
        media_title: "private media",
        preset_modes: [
          "low",
          null,
          2,
          {},
          "",
          " ",
          "line\nbreak",
          "a\u202eb",
          "$(warning)",
          "{{ expression }}",
          "{% statement %}",
          "x".repeat(256),
          "low",
          "High speed",
        ],
      },
    },
    {
      entity_id: "select.hall",
      state: "0",
      attributes: {
        options: Array.from({ length: 1000 }, (_, i) => String(i)),
      },
    },
  ]);
  assert.deepEqual(fan.actionOptions, { preset_modes: ["low", "High speed"] });
  assert.doesNotMatch(JSON.stringify(fan), /private/);
  assert.equal(select.options?.length, 256);
  assert.equal(select.options?.at(-1), "255");
});

test("only lights advertise color modes, separate from selectable effects", () => {
  const attributes = {
    supported_color_modes: ["rgb", "color_temp", 1, "rgb", "bad\nmode"],
    effect_list: ["Pulse"],
  };
  const [light, sensor] = entityCatalog([
    { entity_id: "light.hall", state: "off", attributes },
    { entity_id: "sensor.hall", state: "on", attributes },
  ]);
  assert.deepEqual(light.colorModes, ["rgb", "color_temp"]);
  assert.deepEqual(light.actionOptions, { effect_list: ["Pulse"] });
  assert.equal(sensor.colorModes, undefined);
});

test("numeric attribute names require a valid name and finite decimal value", () => {
  const [entity] = entityCatalog([
    {
      entity_id: "sensor.room",
      state: "ok",
      attributes: {
        zero: 0,
        negative: -345.67,
        "power.avg": " +.75 ",
        "a-b": "-1.25e+4",
        fraction: "123.",
        "invalid key": 42,
        empty: "",
        space: "  ",
        binary: "0b10",
        hex: "0xFF",
        bad: "23°C",
        overflow: "5e999",
        infinite: Infinity,
        nan: NaN,
        enabled: true,
        none: null,
        list: [42],
        mapping: { value: 42 },
      },
    },
  ]);
  assert.deepEqual(entity.numericAttributeNames, [
    "zero",
    "negative",
    "power.avg",
    "a-b",
    "fraction",
  ]);
  assert.doesNotMatch(JSON.stringify(entity), /345\.67|1\.25e|123\.|\.75/);
});

test("omit numeric attribute names if no eligible attribute is numeric", () => {
  for (const attributes of [undefined, {}, { status: "ok", "bad name": 2 }]) {
    const [entity] = entityCatalog([
      { entity_id: "sensor.room", state: "5", attributes },
    ]);
    assert.ok(!Object.hasOwn(entity, "numericAttributeNames"));
  }
});
