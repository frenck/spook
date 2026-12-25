import assert from "node:assert/strict";
import test from "node:test";

import {
  calls,
  linkedRuns,
  stepCall,
} from "../../../src/editor/runs/run-matches.ts";
import { stepLabel, stepLabels } from "../../../src/editor/runs/step-labels.ts";
import { initialStep, type Step } from "../../../src/editor/runs/trace-data.ts";

const automation = {
  triggers: [
    { trigger: "event", enabled: false },
    { triggers: [{ trigger: "state", entity_id: ["binary_sensor.door"] }] },
  ],
  conditions: [
    "{{ is_state('sun.sun', 'below_horizon') }}",
    {
      or: [{ condition: "state", entity_id: ["light.a", "light.b"] }],
    },
  ],
  actions: [
    { alias: "  Porch\non  ", action: "light.turn_on" },
    {
      choose: [
        {
          conditions: [{ condition: "numeric_state", entity_id: "sensor.lux" }],
          sequence: [{ delay: 5 }],
        },
        { alias: "Night", conditions: [], sequence: [] },
      ],
      default: [
        { action: "script.hall", target: { entity_id: "script.hall" } },
      ],
    },
    {
      if: [{ condition: "template" }],
      then: [{ stop: "done" }],
      else: { event: "spook" },
    },
    {
      repeat: {
        while: [{ condition: "time" }],
        sequence: [{ wait_template: "{{ true }}" }],
      },
    },
    { parallel: [{ sequence: [{ scene: "scene.x" }] }, { variables: {} }] },
  ],
};

test("label recorded paths from what each step does or its alias", () => {
  const expected: Record<string, string> = {
    "trigger/1": "State trigger · binary_sensor.door",
    "condition/0": "Template condition",
    "condition/1": "Or condition",
    "condition/1/conditions/0": "State condition · light.a +1",
    "condition/1/conditions/0/entity_id/1":
      "State condition · light.a +1 · light.b",
    "action/0": "Porch on",
    "action/1": "Choose",
    "action/1/choose/0": "Option 1",
    "action/1/choose/0/conditions/0": "Numeric state condition · sensor.lux",
    "action/1/choose/0/sequence/0": "Delay",
    "action/1/choose/1": "Night",
    "action/1/default/0": "script.hall",
    "action/2": "If",
    "action/2/if": "If conditions",
    "action/2/if/condition/0": "Template condition",
    "action/2/then/0": "Stop",
    "action/2/else/0": "Fire event",
    "action/3/repeat": "Repeat iteration",
    "action/3/repeat/while/0": "Time condition",
    "action/3/repeat/sequence/0": "Wait for template",
    "action/4/parallel/0/sequence/0": "Activate scene",
    "action/4/parallel/1/sequence/0": "Set variables",
  };
  for (const [path, label] of Object.entries(expected))
    assert.equal(stepLabel(automation, path), label, path);
  assert.equal(
    stepLabel({ sequence: [{ action: "notify.send" }] }, "sequence/0"),
    "notify.send",
  );
});

test("unknown or reshaped paths fall back to the raw path", () => {
  for (const path of [
    "trigger/9",
    "action/1e0",
    "action/0/then/0",
    "action/1/choose/0/default/0",
    "../action/0",
    "condition/1/entity_id/0",
  ])
    assert.equal(stepLabel(automation, path), undefined, path);
  const long = stepLabel({ actions: [{ alias: "x".repeat(200) }] }, "action/0");
  assert.equal(long?.length, 80);
  assert.deepEqual(
    [...stepLabels(automation, ["action/0", "action/0", "action/9"])],
    [["action/0", "Porch on"]],
  );
});

const step = (path: string, failed = false): Step => ({
  path,
  time: 1,
  outcome: failed ? "Failed" : "Passed",
  failed,
});

test("open a run at its first failure, otherwise at its last step", () => {
  assert.equal(initialStep([]), 0);
  assert.equal(initialStep([step("action/0"), step("action/1")]), 1);
  assert.equal(
    initialStep([
      step("action/0"),
      step("action/1", true),
      step("action/2", true),
    ]),
    1,
  );
});

test("a calling step follows only its own recorded call", () => {
  const time = "2026-03-01T10:01:00.000002Z";
  const child = { domain: "script", item_id: "hall", run_id: "second" };
  const entry = {
    ...child,
    entity_id: "script.hall",
    relation: "child",
    timestamp: { start: time },
    path: "action/0",
    step_time: time,
  };
  const { matches } = linkedRuns({
    limited: false,
    runs: [entry, { ...entry, relation: "caller", run_id: "other" }],
  });
  const call: Step = {
    ...step("action/0"),
    time: matches[0].call.time,
    child: { domain: "script", key: "hall", runId: "second" },
  };
  assert.equal(stepCall(matches, call)?.run.id, "second");
  assert.ok(calls([call], stepCall(matches, call)!, matches[0]));
  assert.equal(stepCall(matches, { ...call, time: 0 }), undefined);
  assert.equal(
    stepCall(matches, { ...call, child: { ...call.child!, runId: "first" } }),
    undefined,
  );
  assert.equal(stepCall([...matches, matches[0]], call), undefined);
});

test("a long name is never cut in the middle of an emoji", () => {
  const alias = "a".repeat(78) + "💡 and some more";
  assert.equal(
    stepLabel({ actions: [{ alias, delay: 1 }] }, "action/0"),
    "a".repeat(78) + "💡…",
  );
});
