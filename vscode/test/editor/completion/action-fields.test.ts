import assert from "node:assert/strict";
import test from "node:test";
import {
  fieldDetail,
  fieldSuggestions,
  inputSuggestions,
  optionSuggestions,
} from "../../../src/editor/completion/action-fields.ts";

import { inputFields } from "../../../src/editor/validation/input-schema.ts";

test("omit fields that conflict with an existing key without excluding unrelated choices", () => {
  const schema = inputFields({
    properties: { brightness: {}, brightness_pct: {}, transition: {} },
    allOf: [{ not: { required: ["brightness", "brightness_pct"] } }],
  });
  const choices = (used: string[]) =>
    fieldSuggestions(undefined, "light.turn_on", used, schema).map((f) => f.id);
  assert.deepEqual(choices(["brightness_pct"]), ["transition"]);
  assert.deepEqual(choices(["brightness"]), ["transition"]);
  assert.deepEqual(choices([]), ["brightness", "brightness_pct", "transition"]);
});

const services = {
  custom: {
    dim: {
      fields: {
        duration: {
          selector: { number: { min: 0, max: 30, unit_of_measurement: "s" } },
        },
        level: { required: true, name: "Level", description: "How bright." },
        advanced: {
          collapsed: true,
          fields: {
            notify: { selector: { boolean: null } },
            mode: {
              selector: {
                select: {
                  options: ["off", { value: "on", label: "Enabled" }, null, {}],
                },
              },
            },
            enabled: { selector: { constant: { value: true } } },
            count: { selector: { constant: { value: 0 } } },
          },
        },
      },
    },
  },
};

test("flatten grouped fields, skip used keys and put required fields first", () => {
  assert.deepEqual(
    fieldSuggestions(services, "custom.dim", ["notify", "enabled", "count"]),
    [
      {
        id: "level",
        required: true,
        detail: "Level",
        description: "How bright.",
      },
      { id: "duration", required: false, detail: "number 0–30 s" },
      { id: "mode", required: false, detail: "select", suggestValues: true },
    ],
  );
});

test("preserve option labels and the scalar types of constants and booleans", () => {
  const options = (field: string) =>
    optionSuggestions(services, "custom.dim", field);
  assert.deepEqual(options("mode"), [
    { value: "off" },
    { value: "on", label: "Enabled" },
  ]);
  assert.deepEqual(options("notify"), [
    { value: "true", type: "boolean" },
    { value: "false", type: "boolean" },
  ]);
  assert.deepEqual(options("enabled"), [{ value: "true", type: "boolean" }]);
  assert.deepEqual(options("count"), [{ value: "0", type: "number" }]);
  assert.deepEqual(options("duration"), []);
});

test("ignore unknown actions, malformed responses and non-scalar selectors", () => {
  for (const response of [
    null,
    [],
    { custom: { dim: { fields: [1] } } },
    { custom: { dim: { fields: { x: null, broken: { fields: [] } } } } },
  ]) {
    assert.deepEqual(fieldSuggestions(response, "custom.dim", []), []);
    assert.deepEqual(optionSuggestions(response, "custom.dim", "x"), []);
  }
  assert.deepEqual(fieldSuggestions(services, "custom.dim.other", []), []);
  const select = { multiple: true, options: ["high"] };
  const fields = { mode: { selector: { select } } };
  assert.deepEqual(
    optionSuggestions({ custom: { dim: { fields } } }, "custom.dim", "mode"),
    [],
  );
});

test("respect schema defaults when the form would require an explicit choice", () => {
  const field = new Map([["behavior", { required: true, default: "each" }]]);
  assert.equal(
    inputSuggestions(field, [], new Map([["behavior", { required: false }]]))[0]
      .required,
    false,
  );
  assert.equal(
    inputSuggestions(field, [], new Map([["behavior", { required: true }]]))[0]
      .required,
    true,
  );
  assert.equal(inputSuggestions(field, [], new Map())[0].required, true);
});

test("show raw brightness, percentages and selector steps without repeating schema ranges", () => {
  assert.equal(
    fieldDetail(
      { number: { min: 0, max: 255 } },
      { type: "integer", minimum: 0, maximum: 255, required: false },
    ),
    "integer 0–255",
  );
  assert.equal(
    fieldDetail({
      number: { min: 0, max: 100, unit_of_measurement: "%", step: 1 },
    }),
    "number 0–100 % · step 1",
  );
  assert.equal(
    fieldDetail({
      number: { min: -100, max: 100, unit_of_measurement: "%", step: "any" },
    }),
    "number -100–100 %",
  );
  assert.equal(
    fieldDetail(
      { number: { step: 0.1, unit_of_measurement: "°C" } },
      { required: false, minimum: -20, maximum: 30 },
    ),
    "number -20–30 °C · step 0.1",
  );
});

test("omit unbounded selector sentinels independently and ignore malformed steps", () => {
  const max = 2 ** 63;
  assert.equal(
    fieldDetail({ number: { min: 0, max, step: 0.001 } }),
    "number ≥ 0 · step 0.001",
  );
  assert.equal(fieldDetail({ number: { min: -max, max: 0 } }), "number ≤ 0");
  assert.equal(fieldDetail({ number: { min: -max, max } }), "number");
  for (const step of [0, -1, Infinity, NaN, "2", max])
    assert.equal(fieldDetail({ number: { max: 1, step } }), "number ≤ 1");
  assert.equal(fieldDetail({ number: { min: 5, max: 2 } }), "number");
});

test("distinguish scalar seconds from duration mapping fields", () => {
  assert.equal(
    fieldDetail({ number: { min: 0, unit_of_measurement: "seconds" } }),
    "number ≥ 0 seconds",
  );
  assert.equal(
    fieldDetail({ duration: null }),
    "duration mapping · hours, minutes, seconds",
  );
  assert.equal(
    fieldDetail(
      {
        duration: {
          enable_day: true,
          enable_second: false,
          enable_millisecond: true,
        },
      },
      { type: "object", required: false },
    ),
    "duration mapping · days, hours, minutes, milliseconds",
  );
});

test("use the color temperature selector's units and legacy mired limits", () => {
  assert.equal(
    fieldDetail({ color_temp: { unit: "kelvin", min: 2000, max: 6500 } }),
    "number 2000–6500 K",
  );
  assert.equal(
    fieldDetail({ color_temp: { max_mireds: 500 } }),
    "number ≤ 500 mired",
  );
});

test("describe form defaults separately from examples without suggesting optional values", () => {
  const catalog = {
    demo: {
      run: {
        fields: {
          count: { default: 0, selector: { number: { min: 0 } } },
          enabled: {
            default: false,
            example: true,
            description: "Send updates.",
          },
          api_key: { default: "private" },
        },
      },
    },
  };
  const [count, enabled, secret] = fieldSuggestions(catalog, "demo.run", []);
  assert.equal(count.description, "Form default: 0");
  assert.equal(count.suggestValues, undefined);
  assert.deepEqual(optionSuggestions(catalog, "demo.run", "count"), []);
  assert.equal(
    enabled.description,
    "Send updates.\n\nForm default: false\n\nExample: true",
  );
  assert.equal(secret.description, undefined);
});

test("script input names preserve case without widening ordinary action fields", () => {
  const fields = {
    roomName: { required: true },
    roomname: {},
    OtherInput: { selector: { boolean: null } },
  };
  const catalog = {
    script: { greet: { fields }, turn_on: { fields } },
    light: { turn_on: { fields } },
  };
  const names = (action: string) =>
    fieldSuggestions(catalog, action, ["roomname"]).map((field) => field.id);
  assert.deepEqual(names("script.greet"), ["roomName", "OtherInput"]);
  assert.deepEqual(names("script.turn_on"), ["variables"]);
  assert.deepEqual(names("light.turn_on"), []);
  assert.equal(
    optionSuggestions(catalog, "script.greet", "OtherInput").length,
    2,
  );
});
