import assert from "node:assert/strict";
import test from "node:test";
import {
  callExample,
  describeExpectation,
  expectedValue,
  verdict,
} from "../src/editor/dry-expectation.ts";
import { prediction } from "../src/editor/dry-run.ts";

test("only suggest checkable scalar values and concrete entity IDs", () => {
  const example = callExample({
    call: "light.turn_on",
    entities: { "light.hall": "changes", invalid: "unknown" },
    data: {
      transition: 0,
      enabled: false,
      color: [0, 1, 2],
      message: "private",
      invalid: Infinity,
    },
  });
  assert.deepEqual(example, {
    action: "light.turn_on",
    targets: ["light.hall"],
    fields: { transition: 0, enabled: false },
  });
  assert.equal(callExample({ call: "../action" }), undefined);
  assert.equal(callExample({ path: "condition/0" }), undefined);
  assert.equal(
    describeExpectation({
      action: "light.turn_on",
      target: { entity_id: "light.hall" },
      data: { transition: 0 },
    }),
    "light.turn_on · light.hall · transition = 0",
  );
  assert.equal(describeExpectation({ no_actions: true }), "No action calls");
});

test("expectation input distinguishes booleans from numbers and rejects invalid values", () => {
  for (const [text, expected] of [
    ["false", false],
    ["true", true],
    ["0", 0],
    ["-2.5", -2.5],
    [" 1e2 ", 100],
  ] as const)
    assert.equal(expectedValue(text), expected);
  for (const invalid of [
    "",
    "NaN",
    "0xff",
    "null",
    "1e999",
    "999999999999999999999",
  ])
    assert.equal(expectedValue(invalid), undefined);
});

test("only an explicit verdict can answer an expectation", () => {
  const answer = { ends: "finished", steps: [] };
  assert.equal(prediction(answer).check, undefined);
  assert.throws(() => prediction(answer, true));
  for (const status of ["passed", "failed", "error", "inconclusive"]) {
    const check = prediction(
      {
        ...answer,
        expectation: { status, message: "Result", path: "action/0" },
      },
      true,
    ).check;
    assert.equal(check?.path, "action/0");
    assert.equal(check?.detail, "Result");
  }
  for (const invalid of [
    null,
    {},
    { status: "unknown", message: "x" },
    { status: "passed", message: "" },
  ])
    assert.throws(() => verdict(invalid));
});
