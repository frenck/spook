import assert from "node:assert/strict";
import test from "node:test";

import {
  inputFields,
  inputHint,
  inputProblem,
  listProblem,
} from "../../../src/editor/validation/input-schema.ts";

test("action inputs retain required fields, open schemas and numeric limits", () => {
  const fields = inputFields({
    type: "object",
    required: ["brightness_pct"],
    properties: {
      brightness_pct: { type: "number", minimum: 0, maximum: 100 },
      color_name: {},
      color_temp_kelvin: { type: "integer", minimum: 0 },
    },
  });
  const brightness = fields.get("brightness_pct")!;
  assert.equal(brightness.required, true);
  assert.equal(inputHint(brightness), "number 0–100");
  assert.equal(inputHint(fields.get("color_temp_kelvin")!), "integer ≥ 0");
  assert.deepEqual(fields.get("color_name"), { required: false });
  for (const value of [
    0,
    100,
    25.5,
    "101",
    "{{ value }}",
    null,
    Infinity,
    [],
    {},
  ])
    assert.equal(inputProblem(brightness, value), undefined);
  for (const value of [-1, 101])
    assert.equal(
      inputProblem(brightness, value),
      "Expected a value between 0 and 100.",
    );
});

test("unknown, malformed and unsafe metadata cannot supply suggestions or bounds", () => {
  for (const schema of [null, [], false, { properties: 5 }])
    assert.equal(inputFields(schema).size, 0);
  const fields = inputFields({
    properties: {
      "bad: key": {},
      missing: null,
      partial: {
        type: "bad",
        enum: ["ok", "line\nbreak"],
        minimum: "1",
        maximum: Infinity,
      },
      broken: { minimum: 3, maximum: 1 },
    },
  });
  assert.deepEqual(
    [...fields],
    [
      ["partial", { required: false }],
      ["broken", { required: false }],
    ],
  );
});

test("unions combine scalar options and use the widest provable bounds", () => {
  const fields = inputFields({
    properties: {
      mode: { oneOf: [{ const: false }, { enum: ["off", 0, false] }] },
      power: { anyOf: [{ maximum: 2, minimum: 1 }, { maximum: 5 }] },
      unknown: { anyOf: [{ maximum: 2, enum: [1, 2] }, {}] },
    },
  });
  assert.deepEqual(fields.get("mode")?.enum, [false, "off", 0]);
  const power = fields.get("power")!;
  assert.equal(inputHint(power), "≤ 5");
  assert.equal(inputProblem(power, 4), undefined);
  assert.equal(inputProblem(power, 6), "Expected a value of at most 5.");
  assert.deepEqual(fields.get("unknown"), { required: false });
});

test("alternative input objects expose optional keys without branch-specific limits", () => {
  const fields = inputFields({
    anyOf: [
      {
        required: ["mode", "speed"],
        properties: { mode: { const: "fan" }, speed: { minimum: 1 } },
      },
      { required: ["mode"], properties: { mode: { const: "off" } } },
    ],
  });
  assert.deepEqual(fields.get("mode"), {
    required: true,
    enum: ["fan", "off"],
  });
  assert.deepEqual(fields.get("speed"), { required: false });
});

test("action inputs retain distinct Probatio exclusions across groups", () => {
  const fields = inputFields({
    type: "object",
    additionalProperties: false,
    properties: {
      color_name: {},
      rgb_color: {},
      white: {},
      brightness: {},
      brightness_pct: {},
    },
    allOf: [
      {
        not: {
          anyOf: [
            { required: ["color_name", "rgb_color"] },
            { required: ["white", "color_name"] },
            { required: ["rgb_color", "color_name"] },
          ],
        },
      },
      { not: { required: ["brightness", "brightness_pct"] } },
    ],
  });
  assert.equal(fields.closed, true);
  assert.deepEqual(fields.exclusivePairs, [
    ["color_name", "rgb_color"],
    ["white", "color_name"],
    ["brightness", "brightness_pct"],
  ]);
});

test("conditional, malformed or unknown pairs cannot rule out inputs", () => {
  const pair = { required: ["a", "b"] };
  const fields = inputFields({
    properties: { a: {}, b: {}, c: {} },
    anyOf: [{ allOf: [{ not: pair }] }, {}],
    allOf: [
      null,
      {},
      { not: { anyOf: [pair], required: ["c"] } },
      {
        not: {
          anyOf: [
            null,
            { ...pair, properties: { a: { const: 1 } } },
            { required: ["a", "b", "c"] },
            { required: ["a", "missing"] },
            { required: ["a", "a"] },
            { required: "ab" },
          ],
        },
      },
    ],
  });
  assert.equal(fields.exclusivePairs, undefined);
});

test("fixed list sizes and individual color channel bounds are independent", () => {
  const channel = { type: "integer", minimum: 0, maximum: 255 };
  const fields = inputFields({
    properties: {
      rgb_color: {
        type: "array",
        minItems: 3,
        maxItems: 3,
        prefixItems: [channel, channel, channel],
      },
      single: { type: "array", minItems: 1, maxItems: 1 },
    },
  });
  const rgb = fields.get("rgb_color")!;
  assert.equal(listProblem(rgb, 3), undefined);
  for (const length of [0, 2, 4])
    assert.equal(
      listProblem(rgb, length),
      "Expected a list of exactly 3 items.",
    );
  assert.equal(inputHint(rgb.prefixItems![1]), "integer 0–255");
  assert.equal(
    listProblem(fields.get("single")!, 0),
    "Expected a list of exactly 1 item.",
  );
});

test("prefixes, alternatives and unsafe counts cannot imply a fixed size", () => {
  const tuple = { type: "array", minItems: 2, maxItems: 2 };
  for (const value of [
    { type: "array", prefixItems: [{}, {}] },
    { minItems: 2, maxItems: 2 },
    { ...tuple, type: "object" },
    { ...tuple, maxItems: 3 },
    { ...tuple, minItems: 3 },
    { anyOf: [tuple, { type: "string" }] },
    { oneOf: [tuple, { type: "array" }] },
    ...[-1, 0.5, "2", Infinity, 2 ** 53].map((count) => ({
      type: "array",
      minItems: count,
      maxItems: count,
    })),
  ]) {
    const field = inputFields({ properties: { value } }).get("value")!;
    assert.equal(listProblem(field, 1), undefined);
  }
});
