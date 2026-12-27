import assert from "node:assert/strict";
import test from "node:test";

import {
  recordedRun,
  runDuration,
  runs,
} from "../../../src/editor/runs/trace-data.ts";

const start = "2026-01-03T13:00:00+01:00";
const finish = "2026-01-03T12:00:04Z";
const run = {
  domain: "automation",
  item_id: "42",
  run_id: "example",
  timestamp: { start, finish },
  state: "stopped",
  script_execution: "finished",
  trigger: "state of light.hall",
};
const config = { id: "42", alias: "Lights" };
function read(trace: unknown) {
  return recordedRun({ ...run, config, trace }, "automation", "42", "example");
}

test("run summaries are scoped, newest first and exclude private descriptions", () => {
  const later = {
    ...run,
    run_id: "later",
    timestamp: { start: finish, finish: null },
    state: "running",
    trigger: "private",
  };
  const result = runs(
    [
      run,
      later,
      null,
      { ...run, item_id: "other" },
      { ...run, domain: "script" },
      { ...run, timestamp: { start: "bad" } },
    ],
    "automation",
    "42",
  );
  assert.deepEqual(result, [
    {
      id: "later",
      start: Date.parse(finish),
      outcome: "Running",
      failed: false,
    },
    {
      id: "example",
      start: Date.parse(start),
      finish: Date.parse(finish),
      trigger: run.trigger,
      outcome: "Finished",
      failed: false,
    },
  ]);
  assert.deepEqual(runs({}, "script", "42"), []);
});

test("distinguish conditions, skipped, cancelled and failed executions", () => {
  const states = [
    "failed_conditions",
    "not_triggered",
    "failed_single",
    "failed_max_runs",
    "cancelled",
    "error",
    "disallowed_recursion_detected",
    "unknown",
  ];
  const result = runs(
    states.map((script_execution) => ({ ...run, script_execution })),
    "automation",
    "42",
  );
  assert.deepEqual(
    result.map((r) => r.outcome),
    [
      "Conditions not met",
      "Not triggered",
      "Skipped · already running",
      "Skipped · run limit reached",
      "Cancelled",
      "Failed",
      "Recursion blocked",
      "Unknown outcome",
    ],
  );
  assert.equal(result[0].failed, false);
  assert.equal(result[5].failed, true);
});

test("steps retain repeats and submillisecond ordering without trace payloads", () => {
  const step = (path: string, us: string, result: object) => ({
    path,
    timestamp: "2026-01-03T12:00:01." + us + "Z",
    result,
    changed_variables: { private: 1 },
  });
  const record = read({
    "action/0": [
      step("action/0", "100001", { choice: 0 }),
      step("action/0", "100003", { enabled: false }),
    ],
    "action/1": [
      step("action/1", "100002", { choice: "then" }),
      { ...step("action/1", "100004", {}), error: "private" },
    ],
    "action/2": [
      null,
      step("action/3", "100005", {}),
      { path: "action/2", timestamp: "bad" },
    ],
  });
  assert.deepEqual(
    record?.steps.map((s) => s.outcome),
    ["Choice 1", "Then branch", "Disabled", "Failed"],
  );
  assert.equal(record?.steps[3].failed, true);
  assert.deepEqual(record?.config, { alias: "Lights" });
  assert.equal(config.id, "42");
  assert.ok(!JSON.stringify(record).includes("private"));
});

test("only finite numeric condition evidence appears in details", () => {
  const path = "condition/0/entity_id/0";
  const record = read({
    [path]: [
      { result: false, state: 80, wanted_state_below: 20 },
      { result: true, state: 0, wanted_state_above: -2, wanted_state_below: 1 },
      { result: false, state: "private", wanted_state_above: 1 },
      {
        result: false,
        state: 4,
        wanted_state_above: Infinity,
        wanted_state_below: "private",
      },
    ].map((result) => ({ path, timestamp: start, result })),
  });
  assert.deepEqual(
    record?.steps.map((s) => s.detail),
    [
      "Value 80 · expected below 20",
      "Value 0 · expected above -2 and below 1",
      undefined,
      undefined,
    ],
  );
  assert.equal(record?.steps[0].outcome, "Not passed");
  assert.equal(record?.steps[1].outcome, "Passed");
});

test("show a recorded value without thresholds only on entity checks", () => {
  const entry = (path: string, state: unknown) => ({
    path,
    timestamp: start,
    result: { result: true, state },
  });
  const path = "condition/0/entity_id/0";
  const record = read({
    [path]: [entry(path, 12), entry(path, Infinity), entry(path, "private")],
    "action/0": [entry("action/0", 12)],
  });
  assert.deepEqual(
    record?.steps.map((step) => step.detail),
    ["Value 12", undefined, undefined, undefined],
  );
});

test("reject mismatched trace identity and preserve script configuration", () => {
  const value = { ...run, config, trace: {} };
  for (const item of [
    null,
    { ...value, config: { id: "other" } },
    { ...value, domain: "script" },
    { ...value, item_id: "other" },
    { ...value, run_id: "other" },
    { ...value, trace: null },
    { ...value, config: [] },
  ]) {
    assert.equal(recordedRun(item, "automation", "42", "example"), undefined);
  }
  assert.deepEqual(
    recordedRun({ ...value, domain: "script" }, "script", "42", "example"),
    { config, steps: [] },
  );
});

test("label triggers and action calls without retaining service arguments", () => {
  const steps = read({
    "trigger/0": [{ path: "trigger/0", timestamp: start }],
    "action/0": [
      {
        path: "action/0",
        timestamp: finish,
        result: { params: { message: "private" } },
      },
    ],
    "action/1": [
      {
        path: "action/1",
        timestamp: finish,
        result: {
          params: {
            domain: "light",
            service: "turn_on",
            service_data: { message: "private" },
          },
        },
      },
    ],
  })?.steps;
  assert.deepEqual(
    steps?.map((step) => step.outcome),
    ["Triggered", "Asked", "Asked"],
  );
  assert.deepEqual(
    steps?.map((step) => step.asked),
    [undefined, undefined, "light.turn_on"],
  );
  assert.ok(!JSON.stringify(steps).includes("private"));
});

test("an aborted run says whether an error or a condition ended it", () => {
  const step = (path: string, timestamp: string, more: object) => ({
    [path]: [{ path, timestamp, ...more }],
  });
  const refused = { result: { result: false } };
  const error = { error: "private" };
  for (const [trace, outcome] of [
    [step("action/0", start, error), "Failed"],
    [step("action/0", start, refused), "Stopped by a condition"],
    // It went on after the error, and a condition stopped it later.
    [
      {
        ...step("action/0", start, error),
        ...step("action/1", finish, refused),
      },
      "Stopped by a condition",
    ],
    // The step around parallel branches has the error of one of them.
    [
      {
        ...step("action/0", start, error),
        ...step("action/0/parallel/1/sequence/0", finish, { result: {} }),
      },
      "Failed",
    ],
    [{}, "Aborted"],
  ] as const) {
    const [read] = runs(
      [{ ...run, script_execution: "aborted", trace }],
      "automation",
      "42",
    );
    assert.equal(read.outcome, outcome);
  }
  const [listed] = runs(
    [{ ...run, script_execution: "aborted" }],
    "automation",
    "42",
  );
  assert.equal(listed.outcome, "Aborted", "A list cannot tell.");
});

test("show short and long recorded durations without inventing an end time", () => {
  const record = { start: 0, id: "one", outcome: "Finished", failed: false };
  for (const [finish, label] of [
    [undefined, undefined],
    [-1, undefined],
    [0, "0 ms"],
    [0.3, "<1 ms"],
    [924.2, "924 ms"],
    [1520, "1.52 s"],
    [60000, "1 min"],
    [3702000, "1 h 1 min 42 s"],
  ] as const)
    assert.equal(runDuration({ ...record, finish }), label);
});

test("a continued wait can time out without failing the run", () => {
  const entries = [
    { completed: false, remaining: 0 },
    { completed: true, remaining: 0 },
    { completed: false, remaining: null },
  ].map((wait) => ({ path: "action/0", timestamp: start, result: { wait } }));
  const trace = recordedRun(
    { ...run, config: {}, trace: { "action/0": entries } },
    "automation",
    "42",
    "example",
  );
  assert.deepEqual(
    trace?.steps.map((s) => [s.outcome, s.failed]),
    [
      ["Timed out", false],
      ["Recorded", false],
      ["Recorded", false],
    ],
  );
});

test("explain a matching state held too briefly without exposing helper or attribute values", () => {
  const path = "action/0/if/condition/0/entity_id/0";
  const results = [
    { result: false, state: "on", duration: start },
    { result: true, state: "private", duration: start },
    { result: false, state: "unavailable", wanted_state: "private" },
    { result: false, state: "private", wanted_state: "off" },
    { result: true, state: "on", duration: "private" },
    { result: true, state: "on", duration: start, wanted_state: "on" },
    { result: false, state: "off\nprivate", wanted_state: "private" },
  ];
  const steps = read({
    [path]: results.map((result) => ({ path, timestamp: finish, result })),
    "action/0": [{ path: "action/0", timestamp: finish, result: results[0] }],
  })!.steps;
  assert.equal(steps[0].outcome, "Not passed");
  assert.deepEqual(
    steps.map((step) => step.detail),
    [
      "Value on · State matched, but not for long enough",
      "State matched for the required duration",
      "Value unavailable",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ],
  );
  assert.doesNotMatch(JSON.stringify(steps), /private|wanted_state|2026-/);
});

test("recent runs show clock and solar triggers without arbitrary descriptions", () => {
  for (const trigger of [
    "time",
    "time pattern",
    "time set in input_datetime.morning",
    "time set in sensor.next_alarm",
    "sun event sunrise",
    "sun event sunset",
    "sun event noon",
    "sun event midnight",
    "sun event dawn",
    "sun event dusk",
  ]) {
    const [row] = runs([{ ...run, trigger }], "automation", "42");
    assert.equal(row.trigger, trigger);
  }
  for (const trigger of [
    "time set in private",
    "time set in sensor.next_alarm at 06:00",
    "time set in sensor.next_alarm\nprivate",
    "sun event sunset private",
    "sun event private",
  ]) {
    const [row] = runs([{ ...run, trigger }], "automation", "42");
    assert.equal(row.trigger, undefined);
  }
});
