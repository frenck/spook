import assert from "node:assert/strict";
import test from "node:test";
import { traceAssumptions } from "../src/editor/trace-assumptions.ts";
import type { Step } from "../src/editor/trace-data.ts";

const condition = {
  condition: "numeric_state",
  entity_id: "input_number.hallway_lux",
  below: 20,
};
function reading(numericState: number, path = "condition/0/entity_id/0"): Step {
  return { path, time: 1, outcome: "Passed", failed: false, numericState };
}

test("recover direct readings from passing and blocked numeric conditions", () => {
  assert.deepEqual(traceAssumptions({ condition }, [reading(0)]), {
    "input_number.hallway_lux": "0",
  });
  const conditions = [
    condition,
    { ...condition, entity_id: ["sensor.a", "sensor.b"] },
  ];
  assert.deepEqual(
    traceAssumptions({ conditions }, [
      { ...reading(80), outcome: "Not passed" },
      reading(-2.5, "condition/1/entity_id/1"),
    ]),
    { "input_number.hallway_lux": "80", "sensor.b": "-2.5" },
  );
});

test("omit conflicting measurements even if a later reading agrees", () => {
  const config = { conditions: [condition, condition] };
  assert.deepEqual(traceAssumptions(config, [reading(12), reading(12)]), {
    "input_number.hallway_lux": "12",
  });
  assert.deepEqual(
    traceAssumptions(config, [
      reading(12),
      reading(13, "condition/1/entity_id/0"),
      reading(12),
    ]),
    {},
  );
});

test("never turn a derived number or ambiguous reference into an entity state", () => {
  for (const change of [
    { attribute: "brightness" },
    { value_template: "{{ value | float * 2 }}" },
    { condition: "state" },
    { entity_id: "{{ entity }}" },
    { entity_id: "sensor.a, sensor.b" },
    { entity_id: ["sensor.a", null] },
    { enabled: false },
  ])
    assert.deepEqual(
      traceAssumptions({ condition: { ...condition, ...change } }, [
        reading(12),
      ]),
      {},
    );
  for (const config of [
    { condition, conditions: [condition] },
    { condition, use_blueprint: {} },
    {},
  ])
    assert.deepEqual(traceAssumptions(config, [reading(12)]), {});
});

test("ignore missing, failed, nonfinite and unaddressable readings", () => {
  const steps = [
    reading(Infinity),
    { ...reading(12), failed: true },
    { ...reading(12), numericState: undefined, detail: "Value 12" },
    ...[
      "condition/0",
      "condition/1/entity_id/0",
      "condition/0/entity_id/1",
      "condition/00/entity_id/0",
      "condition/0/conditions/0/entity_id/0",
      "action/0/entity_id/0",
    ].map((path) => reading(12, path)),
  ];
  assert.deepEqual(traceAssumptions({ condition }, steps), {});
});
