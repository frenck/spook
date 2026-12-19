import assert from "node:assert/strict";
import test from "node:test";
import {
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
