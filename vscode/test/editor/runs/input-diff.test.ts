import assert from "node:assert/strict";
import test from "node:test";

import { inputDiff } from "../../../src/editor/runs/input-diff.ts";

function inputs(values: Record<string, number | boolean | string>) {
  return new Map(Object.entries(values));
}

test("align changed script fields and trigger evidence, retaining zero and false", () => {
  const before = inputs({
    "trigger.platform": "state",
    "trigger.entity_id": "light.hall",
    "field.speed": 0,
    "field.quiet": false,
    "field.unchanged": 4,
  });
  const after = inputs({
    "trigger.idx": "23",
    "trigger.platform": "numeric_state",
    "field.speed": 1.5,
    "field.unchanged": 4,
  });
  assert.deepEqual(inputDiff(before, after), [
    [
      "field.quiet · false",
      "field.speed · 0",
      "trigger.entity_id · light.hall",
      "trigger.idx · Not recorded",
      "trigger.platform · state",
    ],
    [
      "field.quiet · Not recorded",
      "field.speed · 1.5",
      "trigger.entity_id · Not recorded",
      "trigger.idx · 23",
      "trigger.platform · numeric_state",
    ],
  ]);
  assert.deepEqual(inputDiff(before, before), [[], []]);
});

test("omit the pair for unsafe values, private fields and unrecognized keys", () => {
  const unsafe = inputs({
    "field.balance": 98334,
    "field.api_token": 111,
    "field.entry_code": 123,
    "field.key": true,
    "field.name\n#": 999,
    "field.level": "42",
    "field.raw": "private",
    "field.maximum": Infinity,
    arbitrary: 3,
    "trigger.id": "private",
    "trigger.platform": "event\n# message",
    "trigger.entity_id": "light.room.private",
    "trigger.idx": "1234567",
  });
  const other = inputs({ "field.level": 42, "trigger.platform": "state" });
  assert.deepEqual(inputDiff(unsafe, other), [[], []]);
  assert.deepEqual(inputDiff(other, unsafe), [[], []]);
  assert.deepEqual(
    inputDiff(
      new Map(),
      inputs({
        "trigger.entity_id": "sensor." + "a".repeat(32),
        "trigger.platform": "state\u202e",
        "trigger.idx": "0\n",
      }),
    ),
    [[], []],
  );
});

test("only the first ten safe changes in sorted order are compared", () => {
  const values = Array.from("lkjihgfedcba", (letter) => "field." + letter);
  const a = new Map(values.map((key) => [key, false]));
  const b = inputs({ "field.a": false });
  const [left, right] = inputDiff(a, b);
  const keys = Array.from("bcdefghijk", (letter) => "field." + letter);
  assert.deepEqual(
    left,
    keys.map((key) => key + " · false"),
  );
  assert.deepEqual(
    right,
    keys.map((key) => key + " · Not recorded"),
  );
});

test("distinguish an unavailable recording from an empty set of inputs", () => {
  const unavailable = [
    ["Input comparison unavailable"],
    ["Input comparison unavailable"],
  ];
  assert.deepEqual(inputDiff(), [[], []]);
  assert.deepEqual(inputDiff(new Map(), new Map()), [[], []]);
  assert.deepEqual(inputDiff(new Map()), unavailable);
  assert.deepEqual(
    inputDiff(undefined, inputs({ "field.level": 2 })),
    unavailable,
  );
});
