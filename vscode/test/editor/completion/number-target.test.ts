import assert from "node:assert/strict";
import test from "node:test";

import { numberTarget } from "../../../src/editor/completion/number-target.ts";
import type { Entity } from "../../../src/editor/home/entities.ts";

const helper: Entity = {
  id: "input_number.offset",
  state: "-2",
  unit: "°C",
  bounds: { min: -10, max: 10, step: 0.5 },
};
const target = (...entities: Entity[]) =>
  numberTarget("input_number.set_value", "value", entities);

test("use the displayed number bounds and intersect ranges inclusively", () => {
  assert.deepEqual(target(helper), {
    min: -10,
    max: 10,
    step: 0.5,
    unit: "°C",
  });
  const number = { ...helper, id: "number.offset", unit: undefined };
  assert.deepEqual(
    numberTarget("number.set_value", "value", [number]),
    number.bounds,
  );
  const upper = {
    ...helper,
    id: "input_number.high",
    bounds: { min: 10, max: 20, step: 0.5 },
  };
  assert.deepEqual(target(upper, helper), {
    min: 10,
    max: 10,
    step: 0.5,
    unit: "°C",
  });
  assert.equal(
    target(helper, { ...upper, bounds: { min: 11, max: 20 } }),
    undefined,
  );
});

test("omit incompatible or missing step hints without changing the interval", () => {
  const a = { ...helper, bounds: { min: 0.1, max: 4, step: 0.1 } };
  const b = {
    ...helper,
    id: "input_number.other",
    bounds: { min: 0.3, max: 5, step: 0.1 },
  };
  assert.deepEqual(target(a, b), { min: 0.3, max: 4, step: 0.1, unit: "°C" });
  for (const step of [0.2, 0, Infinity, NaN, undefined]) {
    const other = { ...b, bounds: { ...b.bounds, step } };
    for (const pair of [
      [a, other],
      [other, a],
    ])
      assert.deepEqual(target(...pair), { min: 0.3, max: 4, unit: "°C" });
  }
  const near = { ...b, bounds: { ...b.bounds, min: 0.3000000001 } };
  assert.equal(target(a, near)?.step, undefined);
  const tiny = { ...a, bounds: { ...a.bounds, min: -1e-8, step: 1e-8 } };
  assert.equal(
    target(tiny, { ...b, bounds: { ...b.bounds, min: 2e-8, step: 1e-8 } })
      ?.step,
    1e-8,
  );
  const shifted = { ...b, bounds: { ...b.bounds, min: 0.35 } };
  assert.deepEqual(target(a, shifted), { min: 0.35, max: 4, unit: "°C" });
});

test("require exact service and field plus complete compatible target evidence", () => {
  assert.equal(target(), undefined);
  assert.equal(
    numberTarget("input_number.increment", "value", [helper]),
    undefined,
  );
  assert.equal(numberTarget("number.set_value", "value", [helper]), undefined);
  assert.equal(
    numberTarget("input_number.set_value", "other", [helper]),
    undefined,
  );
  for (const change of [
    { id: "number.offset" },
    { unit: "°F" },
    { unit: undefined },
    { state: "unknown" },
    { state: "unavailable" },
    { bounds: undefined },
    { bounds: { min: 0, max: Infinity } },
    { bounds: { min: NaN, max: 8 } },
    { bounds: { min: 5, max: 2 } },
  ])
    assert.equal(target(helper, { ...helper, ...change }), undefined);
});
