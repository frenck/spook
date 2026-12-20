import assert from "node:assert/strict";
import test from "node:test";
import { checkHeap, checkTimings } from "./budgets.ts";

const baseline = {
  openMs: 429,
  firstCompletionMs: 302,
  medianCompletionMs: 31,
  validationMs: 328,
  reconnectMs: 269,
  slowReconnectMs: 700,
  slowOpenMs: 649,
  offlineCompletionMs: 25,
};

test("a single outlier passes but a repeated slowdown identifies every affected measurement", () => {
  const slow = { ...baseline, openMs: 2100, offlineCompletionMs: 500 };
  assert.deepEqual(checkTimings([slow, baseline, baseline]), baseline);
  assert.throws(
    () => checkTimings([slow, baseline, slow]),
    /openMs.*\nofflineCompletionMs/,
  );
});

test("incomplete or invalid runs cannot be hidden by a healthy median", () => {
  assert.throws(() => checkTimings([baseline, baseline]));
  for (const sample of [
    {},
    { ...baseline, validationMs: NaN },
    { ...baseline, slowOpenMs: -1 },
  ])
    assert.throws(() => checkTimings([baseline, sample, baseline]), /Invalid/);
});

test("heap limits use retained growth for each host and reject missing readings", () => {
  checkHeap("Web", 17.7, 18.1);
  checkHeap("Studio", 61.7, 63.1);
  checkHeap("Studio", 80, 76);
  assert.throws(() => checkHeap("Web", 18, 23), /Web retained/);
  assert.throws(() => checkHeap("Studio", 62, 75), /Studio retained/);
  assert.throws(() => checkHeap("Studio", 0, 10), /Invalid/);
});
