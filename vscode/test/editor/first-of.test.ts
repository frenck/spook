import assert from "node:assert/strict";
import test from "node:test";

import { firstOf } from "../../src/editor/first-of.ts";

test("a short list says how many lines it leaves out", () => {
  const lines = ["a", "b", "c", "d"];
  assert.deepEqual(firstOf(lines, 4), lines);
  assert.deepEqual(firstOf(lines, 3), ["a", "b", "c", "… 1 more"]);
  assert.deepEqual(firstOf([], 3), []);
});
