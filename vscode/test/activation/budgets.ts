import assert from "node:assert/strict";

// Compare three fresh Studio profiles on the same machine. A single slow
// launch should not fail the run, but every sample must be complete.
const limits = {
  openMs: 1000,
  firstCompletionMs: 750,
  medianCompletionMs: 100,
  validationMs: 500,
  reconnectMs: 1000,
  slowReconnectMs: 2000,
  slowOpenMs: 2000,
  offlineCompletionMs: 200,
};

export function checkTimings(samples: Record<string, number>[]) {
  assert.equal(samples.length, 3);
  const lights = samples[0].lightCount;
  assert.ok(
    Number.isSafeInteger(lights) &&
      lights > 0 &&
      samples.every((sample) => sample.lightCount === lights),
    "Invalid or inconsistent Studio light count",
  );
  const failures = [];
  const medians: Record<string, number> = {};
  for (const [name, limit] of Object.entries(limits)) {
    const values = samples.map((sample) => sample[name]);
    assert.ok(
      values.every((n) => Number.isSafeInteger(n) && n >= 0),
      "Invalid " + name,
    );
    const median = values.sort((a, b) => a - b)[1];
    medians[name] = median;
    if (median > limit)
      failures.push(name + " " + median + " ms exceeds " + limit + " ms");
  }
  assert.equal(failures.length, 0, failures.join("\n"));
  return medians;
}

// Both hosts include other extensions. Use generous growth limits after
// collection, alongside the exact socket and subscription checks.
export function checkHeap(
  host: "Web" | "Studio",
  initial: number,
  settled: number,
) {
  assert.ok(
    [initial, settled].every((n) => Number.isFinite(n) && n > 0),
    "Invalid heap measurement",
  );
  const limit = host === "Web" ? 4 : 12;
  const growth = settled - initial;
  assert.ok(
    growth <= limit,
    host +
      " retained " +
      Math.round(growth * 1048576) +
      " bytes above baseline (limit " +
      limit +
      " MiB)",
  );
}
