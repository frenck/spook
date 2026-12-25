import assert from "node:assert/strict";
import test from "node:test";

import { calls, linkedRuns } from "../../../src/editor/runs/run-matches.ts";
import { recordedRun } from "../../../src/editor/runs/trace-data.ts";

const start = "2026-03-01T10:01:00.000001Z";
const next = "2026-03-01T10:01:00.000002Z";
const path = "action/0/repeat/sequence/0";
const child = { domain: "script", item_id: "hall", run_id: "second" };
const link = {
  ...child,
  entity_id: "script.hall",
  relation: "child",
  timestamp: { start: next },
  path,
  step_time: next,
};

test("a repeated call must match both the visit and the complete child identity", () => {
  const steps = recordedRun(
    {
      domain: "automation",
      item_id: "42",
      run_id: "parent",
      config: {},
      trace: {
        [path]: [
          { path, timestamp: start, child_id: { ...child, run_id: "first" } },
          { path, timestamp: next, child_id: { ...child, payload: "private" } },
        ],
      },
    },
    "automation",
    "42",
    "parent",
  )!.steps;
  const {
    matches: [match],
  } = linkedRuns({ limited: false, runs: [link] });
  assert.ok(calls(steps, match, match));
  assert.ok(!JSON.stringify(steps).includes("private"));
  assert.equal(calls(steps, { ...match, call: steps[0] }, match), false);
  for (const change of [
    { domain: "automation" as const },
    { key: "other" },
    { run: { ...match.run, id: "first" } },
  ])
    assert.equal(calls(steps, match, { ...match, ...change }), false);
});

test("caller results preserve the calling step and flag incomplete links", () => {
  const caller = {
    ...link,
    relation: "caller",
    domain: "automation",
    item_id: "42",
    entity_id: "automation.hall",
    run_id: "parent",
  };
  const result = linkedRuns({
    limited: false,
    runs: [
      caller,
      { ...link, relation: "context" },
      { ...link, step_time: null },
      { ...link, path: "../other" },
    ],
  });
  assert.equal(result.limited, true);
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].relation, "caller");
  assert.equal(result.matches[0].call.path, path);
  assert.equal(result.matches[0].call.time, Date.parse(next) + 0.002);
});
