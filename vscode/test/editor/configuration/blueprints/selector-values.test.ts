import assert from "node:assert/strict";
import test from "node:test";

import {
  selectorValues,
  suggestedValues,
} from "../../../../src/editor/configuration/blueprints/selector-values.ts";

test("boolean choices are limited to options supported by the selector", () => {
  for (const [selector, key] of [
    ["boolean", "read_only"],
    ["entity", "multiple"],
    ["area", "reorder"],
    ["duration", "enable_second"],
    ["duration", "allow_negative"],
    ["location", "radius"],
    ["select", "custom_value"],
    ["target", "primary_entities_only"],
    ["text", "multiline"],
  ])
    assert.deepEqual(selectorValues(selector, key), ["true", "false"]);
  assert.deepEqual(selectorValues("device", "reorder"), []);
  assert.deepEqual(selectorValues("target", "multiple"), []);
  assert.deepEqual(selectorValues("unknown", "read_only"), []);
});

test("offer only the configuration literals for each selector mode", () => {
  const modes = {
    automation_behavior: ["trigger", "condition"],
    duration: ["positive", "signed", "offset"],
    number: ["box", "slider"],
    numeric_threshold: ["crossed", "changed", "is"],
    select: ["list", "dropdown"],
  };
  for (const [selector, values] of Object.entries(modes))
    assert.deepEqual(selectorValues(selector, "mode"), values);
  assert.deepEqual(selectorValues("number", "step"), ["any"]);
  assert.deepEqual(selectorValues("color_temp", "unit"), ["kelvin", "mired"]);
  assert.deepEqual(selectorValues("qr_code", "error_correction_level"), [
    "low",
    "medium",
    "quartile",
    "high",
  ]);
  assert.deepEqual(selectorValues("text", "type"), [
    "color",
    "date",
    "datetime-local",
    "email",
    "month",
    "number",
    "password",
    "search",
    "tel",
    "text",
    "time",
    "url",
    "week",
  ]);
});

test("distinguish device class platforms from dynamic domains and free text", () => {
  const domains = selectorValues("device_class", "domain");
  assert.ok(domains.includes("binary_sensor"));
  assert.ok(!domains.includes("light"));
  domains.push("light");
  assert.ok(!selectorValues("device_class", "domain").includes("light"));
  assert.deepEqual(selectorValues("entity", "domain"), []);
  assert.deepEqual(selectorValues("text", "autocomplete"), []);
  assert.deepEqual(selectorValues("select", "options"), []);
  assert.deepEqual(selectorValues("constant", "value"), []);
  assert.deepEqual(selectorValues("__proto__", "read_only"), []);
});

test("suggest names that an integration can extend, limited by the domains", () => {
  assert.ok(
    suggestedValues("entity filter", "domain").includes("input_boolean"),
  );
  assert.ok(suggestedValues("entity", "domain").includes("light"));
  assert.deepEqual(
    suggestedValues("entity filter", "device_class", ["valve", "custom"]),
    ["gas", "water"],
  );
  const all = suggestedValues("entity filter", "device_class");
  assert.equal(all.length, new Set(all).size);
  assert.ok(all.includes("curtain") && all.includes("motion"));
  assert.deepEqual(suggestedValues("device filter", "manufacturer"), []);
  assert.ok(suggestedValues("state_class", "state_classes").includes("total"));
  // Not a mistake to use another one, so it is not a fixed choice.
  assert.deepEqual(selectorValues("entity filter", "domain"), []);
});
