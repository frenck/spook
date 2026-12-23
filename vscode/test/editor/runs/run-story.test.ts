import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../src/connection/session.ts";
import {
  failedHere,
  fullError,
  runEnding,
  runSentence,
  runStory,
  settledRun,
} from "../../../src/editor/runs/run-story.ts";
import { recordedRun, runs } from "../../../src/editor/runs/trace-data.ts";
import { stepLabels } from "../../../src/editor/runs/step-labels.ts";
import type { Recording } from "../../../src/editor/runs/trace-viewer.ts";
import { useDutch } from "../../dutch.ts";

const day = "2026-03-01T";
const at = (second: number) =>
  `${day}18:00:${String(second).padStart(2, "0")}+00:00`;
const visit = (path: string, second: number, more = {}) => ({
  [path]: [{ path, timestamp: at(second), ...more }],
});
const motion = {
  changed_variables: {
    trigger: {
      platform: "state",
      entity_id: "binary_sensor.hall",
      to_state: { attributes: { friendly_name: "Hallway motion" } },
    },
  },
};
const trigger = visit("trigger/0", 0, motion);

type Options = {
  trace?: object;
  config?: object;
  run?: object;
  ending?: object;
  lines?: Record<string, number>;
};

function sentence({ trace, config, run, ending, lines = {} }: Options) {
  const value = {
    domain: "automation",
    item_id: "42",
    run_id: "one",
    script_execution: "finished",
    timestamp: { start: at(0), finish: at(3) },
    config: { triggers: [{ trigger: "state" }], actions: [], ...config },
    trace: { ...trigger, ...trace },
    ...run,
  };
  const recorded = recordedRun(value, "automation", "42", "one")!;
  const { steps } = recorded;
  const known = ending && {
    errors: new Map(),
    cutOff: false,
    replaced: false,
    ...ending,
  };
  const labels = stepLabels(
    recorded.config,
    steps.map(({ path }) => path),
  );
  const nameOf = (id: string) => (id === "script.night" ? "Night" : undefined);
  const recording = {
    clock: { timeZone: "UTC" },
    run: settledRun(runs([value], "automation", "42")[0], known),
    steps,
    story: runStory(value, recorded.config, steps, labels, known, nameOf),
  } as unknown as Recording;
  return runSentence(recording, ({ path }) => lines[path])
    .replace(/Mar 1, 2026, /, "")
    .replace(/\s/g, " ");
}

const refused = { result: { result: false } };
const error = { error: "Unknown entity." };

test("every way a run can end has its own sentence", () => {
  const actions = { config: { actions: [{}] } };
  const cases: [Options, string][] = [
    [{}, "finished after 3 s"],
    [{ run: { timestamp: { start: at(0) } } }, "finished"],
    [
      { trace: visit("action/0", 1, { result: { stop: "Enough" } }) },
      "ended by its own stop action",
    ],
    [
      {
        config: { conditions: [{}] },
        trace: visit("condition/0", 1, refused),
        run: { script_execution: "failed_conditions" },
      },
      "stopped at its condition",
    ],
    [
      {
        config: { conditions: [{}, {}] },
        trace: {
          ...visit("condition/0", 1, { result: { result: true } }),
          ...visit("condition/1", 2, refused),
        },
        run: { script_execution: "failed_conditions" },
      },
      "stopped at condition 2",
    ],
    [
      {
        ...actions,
        trace: visit("action/0", 1, refused),
        run: { script_execution: "aborted" },
        lines: { "action/0": 12 },
      },
      "stopped at the condition on line 12",
    ],
    [
      {
        ...actions,
        trace: visit("action/0", 1, refused),
        run: { script_execution: "aborted" },
      },
      "stopped at a condition in its actions",
    ],
    [
      {
        ...actions,
        trace: visit("action/0", 1, error),
        run: { script_execution: "aborted" },
        lines: { "action/0": 9 },
      },
      "failed on line 9",
    ],
    [
      {
        run: { script_execution: "error" },
        ending: { error: "Template went wrong." },
      },
      "failed: Template went wrong",
    ],
    [{ run: { script_execution: "error" } }, "failed"],
    [
      {
        ...actions,
        trace: visit("action/0", 1, {
          error: "",
          result: { wait: { completed: false, remaining: 0 }, timeout: true },
        }),
        run: { script_execution: "aborted" },
        lines: { "action/0": 7 },
      },
      "gave up waiting on line 7",
    ],
    [
      { run: { script_execution: "failed_single" } },
      "skipped because an earlier run was still going",
    ],
    [
      { run: { script_execution: "failed_max_runs" } },
      "skipped because too many runs were still going",
    ],
    [{ run: { script_execution: "cancelled" } }, "stopped before it was done"],
    [
      { run: { script_execution: "cancelled" }, ending: { replaced: true } },
      "stopped because it started again",
    ],
    [
      { run: { script_execution: "disallowed_recursion_detected" } },
      "not run because it was called from inside itself",
    ],
    [
      { run: { state: "running", script_execution: null } },
      "still going when Spook read it",
    ],
    [
      { run: { state: "running" }, ending: { cutOff: true } },
      "cut off because Home Assistant stopped",
    ],
    [
      { run: { script_execution: "something new" } },
      "and Home Assistant did not record how it ended",
    ],
  ];
  for (const [options, expected] of cases)
    assert.equal(
      sentence(options),
      `Started by Hallway motion at 6:00 PM, ${expected}.`,
    );
});

test("a trigger that did not fire is no run", () => {
  assert.equal(
    sentence({ run: { not_triggered: true } }),
    "A trigger looked at a change at 6:00 PM, and did not start this.",
  );
});

test("who started it has a name, or stays out of the sentence", () => {
  const from = (details: object | undefined, more: Options = {}) =>
    sentence({
      ...more,
      trace: {
        ...visit("trigger/0", 0, { changed_variables: { trigger: details } }),
      },
    }).split(",")[0];
  assert.equal(
    from({ alias: "Motion in the hall", entity_id: "light.a" }),
    "Started by Motion in the hall at 6:00 PM",
  );
  assert.equal(
    from({ entity_id: "script.night" }),
    "Started by Night at 6:00 PM",
  );
  assert.equal(from({ entity_id: "light.a" }), "Started by light.a at 6:00 PM");
  assert.equal(from({}), "Started by State trigger at 6:00 PM");
  assert.equal(
    sentence({ ending: { calledBy: "script.night" } }).split(",")[0],
    "Called by Night at 6:00 PM",
  );
  const manual = { trigger: [{ path: "trigger", timestamp: at(0) }] };
  assert.equal(
    sentence({ run: { trace: manual } }),
    "Started at 6:00 PM, finished after 3 s.",
  );
});

test("an error that did not stop the run is not how it ended", () => {
  assert.equal(
    sentence({
      config: { actions: [{}, {}] },
      trace: {
        ...visit("action/0", 1, error),
        ...visit("action/1", 2, { result: {} }),
      },
    }),
    "Started by Hallway motion at 6:00 PM, finished after 3 s.",
  );
});

test("only the deepest failed step is where it went wrong", () => {
  const steps = ["action/0", "action/0/then/1", "action/01"].map(
    (path, time) => ({ path, time, outcome: "Failed", failed: true }),
  );
  assert.deepEqual(
    steps.map((step) => failedHere(steps, step)),
    [false, true, true],
  );
});

test("the full error is of the step that was asked about", () => {
  const value = {
    error: "Whole run",
    trace: {
      "action/0": [
        { timestamp: at(1), error: "First time" },
        {
          timestamp: at(2),
          error: "Second time",
          template_errors: ["Second time", "And a template"],
        },
      ],
    },
  };
  const step = (time: number) => ({
    path: "action/0",
    time: Date.parse(at(time)),
    outcome: "Failed",
    failed: true,
  });
  assert.equal(fullError(value, step(1)), "First time");
  assert.equal(fullError(value, step(2)), "Second time\n\nAnd a template");
  assert.equal(fullError(value, step(9)), "Whole run");
  assert.equal(fullError({ trace: {} }), undefined);
});

test("an ending that makes no sense is left alone", async () => {
  const remote = {
    client: {
      result: { capabilities: ["run.ending"] },
      request: async () => ({
        errors: [{ path: 1 }, { path: "action/0", step_time: "soon" }, null],
        called_by: 5,
      }),
    },
  } as unknown as Remote;
  const id = { domain: "script", key: "a", runId: "b" } as const;
  assert.deepEqual(await runEnding(remote, id), {
    errors: new Map(),
    cutOff: false,
    replaced: false,
  });
});

test("the sentence is one in another language too", (context) => {
  useDutch(context);
  assert.match(sentence({}), /^Gestart door Hallway motion.*3 s\.$/);
  assert.doesNotMatch(
    sentence({ run: { script_execution: "failed_single" } }),
    /skipped/,
  );
});
