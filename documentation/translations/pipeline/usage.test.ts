import assert from "node:assert/strict";
import { test } from "node:test";

import { UsageLog } from "./usage.ts";

// What the API answers with, for a translation and a review.
const translation = {
  input_tokens: 1_200,
  output_tokens: 3_500,
  cache_creation_input_tokens: 4_500,
  cache_read_input_tokens: 0,
};
const cached = {
  input_tokens: 900,
  output_tokens: 2_800,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 4_500,
};
const review = {
  input_tokens: 2_000,
  output_tokens: 1_000,
  cache_creation_input_tokens: null,
  cache_read_input_tokens: null,
};

test("tokens add up per model and in total", () => {
  const log = new UsageLog();
  log.record("claude-opus-5-5", translation);
  log.record("claude-opus-5-5", cached);
  log.record("claude-sonnet-5-5", review);

  assert.deepEqual(log.byModel(), [
    [
      "claude-opus-5-5",
      {
        calls: 2,
        input: 2_100,
        output: 6_300,
        cacheWrite: 4_500,
        cacheRead: 4_500,
      },
    ],
    [
      "claude-sonnet-5-5",
      { calls: 1, input: 2_000, output: 1_000, cacheWrite: 0, cacheRead: 0 },
    ],
  ]);
  assert.deepEqual(log.total(), {
    calls: 3,
    input: 4_100,
    output: 7_300,
    cacheWrite: 4_500,
    cacheRead: 4_500,
  });
});

test("the summary has a line per model and a total", () => {
  const log = new UsageLog();
  log.record("claude-sonnet-5-5", review);
  log.record("claude-opus-5-5", translation);

  assert.deepEqual(log.summary(), [
    "Tokens used:",
    "  claude-opus-5-5    1 call(s), 1,200 input, 3,500 output, 4,500 cache write, 0 cache read",
    "  claude-sonnet-5-5  1 call(s), 2,000 input, 1,000 output, 0 cache write, 0 cache read",
    "  total              2 call(s), 3,200 input, 4,500 output, 4,500 cache write, 0 cache read",
  ]);
});

test("a run that asked no model says nothing about tokens", () => {
  const log = new UsageLog();
  assert.deepEqual(log.summary(), []);
  assert.equal(log.total().calls, 0);
});

test("the JSON line holds the same numbers, and what the run was", () => {
  const log = new UsageLog();
  log.record("claude-opus-5-5", translation);

  const line = JSON.parse(log.json({ lang: "nl" })) as Record<string, unknown>;
  assert.equal(line.lang, "nl");
  assert.deepEqual(line.total, log.total());
  assert.deepEqual(line.models, { "claude-opus-5-5": log.total() });
});
