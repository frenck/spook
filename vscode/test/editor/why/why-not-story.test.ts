import assert from "node:assert/strict";
import test from "node:test";

import { type Fact, whyNotAnswer } from "../../../src/editor/why/facts.ts";
import { at, read, tellWhyNot, whyNotFacts } from "./answers.ts";

const saidNo = {
  finding: "condition_said_no",
  when: at("23:14:04"),
  run_id: "run",
  at_step: "condition/0",
  condition: {
    condition: "numeric_state",
    entity_id: "sensor.lux",
    below: 20,
  },
  seen: { entity_id: "sensor.lux", state: 34 },
  rests_on: ["trace"],
};

const rows = (...findings: Fact[]) =>
  read(tellWhyNot(whyNotFacts(findings))).rows;

test("the condition that said no, with what it wanted, what it was and its line", () => {
  const story = tellWhyNot(whyNotFacts([saidNo]));
  assert.deepEqual(read(story), {
    heading: "Hallway lighting",
    rows: [
      "A trigger happened at 11:14 PM, and a condition said no. Hallway lux had to be below 20 lx. It was 34 lx.",
    ],
    notes: ["The recorder keeps 10 days."],
  });
  const [{ line, run, source }] = story.rows;
  assert.deepEqual(line, {
    id: "automation.lighting",
    key: "187",
    path: "condition/0",
    runId: "run",
  });
  assert.equal(run?.runId, "run");
  assert.equal(source, "From a kept run");
});

test("the same reason over and over is one line, with the last and a count", () => {
  const other = { ...saidNo, seen: { entity_id: "sensor.lux", state: 40 } };
  assert.deepEqual(
    rows(
      saidNo,
      { ...other, when: at("22:00:00") },
      { finding: "ran", when: at("21:00:00"), ended: "finished", run_id: "a" },
      { ...other, when: at("20:00:00") },
    ),
    [
      "A trigger happened at 11:14 PM, and a condition said no. Hallway lux had to be below 20 lx. It was 34 lx. This happened 3 times. This was the last.",
      "It did run, at 9:00 PM.",
    ],
  );
});

test("a condition is worded as far as its facts go", () => {
  const said = (condition: unknown, seen?: Fact) =>
    rows({ ...saidNo, condition, seen })[0].replace(/^.*?said no\. ?/, "");
  const lux = { condition: "numeric_state", entity_id: "sensor.lux" };
  assert.equal(
    said({ ...lux, above: 5, below: 20 }, { state: 34 }),
    "Hallway lux had to be above 5 lx and below 20 lx. It was 34 lx.",
  );
  assert.equal(
    said({ ...lux, above: "sensor.limit" }),
    "Hallway lux had to be above sensor.limit.",
  );
  assert.equal(
    said(
      {
        condition: "state",
        entity_id: "binary_sensor.motion",
        state: "off",
        alias: "Nobody there",
      },
      { state: "on" },
    ),
    "It is called “Nobody there”. Hallway motion had to be Clear. It was Detected.",
  );
  assert.equal(
    said(
      {
        condition: "state",
        entity_id: "binary_sensor.motion",
        state: ["off"],
        for: "00:05:00",
      },
      { state: "off" },
    ),
    "Hallway motion was Clear, but not for long enough.",
  );
  assert.equal(
    said("{{ is_state('light.a', 'on') }}"),
    "It was a template, and it said no.",
  );
  assert.equal(
    said({ condition: "zone", entity_id: "person.anna" }),
    "It was a condition of the type Zone.",
  );
  assert.equal(said(undefined), "");
  assert.match(
    said({ condition: "time", after: "18:00:00" }, { time: "17:30:00" }),
    /18:00.*It was 17:30:00\.$/,
  );
});

test("skipped, still going, stopped and failed runs each say so", () => {
  const when = at("23:14:04");
  assert.deepEqual(
    rows(
      { finding: "still_running", when, run_id: "a" },
      { finding: "too_many_runs", when, run_id: "b" },
      { finding: "error", when, run_id: "c", error: "No such action" },
      { finding: "ran", when, run_id: "d", ended: null },
      {
        finding: "ran",
        when,
        run_id: "e",
        ended: "aborted",
        at_step: "action/1",
      },
      { finding: "ran", when, run_id: "f", ended: "cancelled" },
      { finding: "trigger_did_not_fire", when, run_id: "g" },
      { finding: "something new", when },
    ),
    [
      "A trigger happened at 11:14 PM, but an earlier run was still going. Its mode is single, so it was skipped.",
      "A trigger happened at 11:14 PM, but as many runs were going as its mode allows, so it was skipped.",
      "It did run, at 11:14 PM, and stopped with an error. No such action",
      "It did run, at 11:14 PM. It is still running.",
      "It did run, at 11:14 PM. A condition in its actions stopped it.",
      "It did run, at 11:14 PM. It was cancelled.",
      "One of its triggers looked at a change at 11:14 PM, and did not fire.",
    ],
  );
});

test("off, not loaded and no trigger are worked out from the history", () => {
  const off = {
    finding: "was_off",
    start: at("20:00:00"),
    end: at("23:00:00"),
    rests_on: ["recorder_state"],
  };
  const story = tellWhyNot(
    whyNotFacts([
      off,
      { ...off, finding: "was_not_on", state: "unavailable" },
      { finding: "is_off_now", rests_on: ["live_state"] },
    ]),
  );
  assert.deepEqual(read(story).rows, [
    "It was turned off from 8:00 PM to 11:00 PM.",
    "It was not loaded from 8:00 PM to 11:00 PM. Its state was Unavailable.",
    "It is not turned on now. Whether it was before is not on record.",
  ]);
  assert.deepEqual(
    story.rows.map((row) => row.source),
    [
      "Worked out from the history",
      "Worked out from the history",
      "From how it is now",
    ],
  );
});

const watched = (more: Fact) => ({
  path: "trigger/0",
  platform: "state",
  watched: [{ entity_id: "binary_sensor.motion", changes: 0, ...more }],
});

test("each trigger says what it waited for, with its line", () => {
  const story = tellWhyNot(
    whyNotFacts([
      {
        finding: "never_triggered",
        triggers: [
          watched({ changes: 4, missed: { to: ["on"] } }),
          {
            path: "trigger/1",
            platform: "numeric_state",
            watched: [
              {
                entity_id: "sensor.lux",
                changes: 9,
                highest: 88.5,
                lowest: 30,
                missed: { above: 100 },
              },
              {
                entity_id: "sensor.lux",
                changes: 9,
                highest: 88.5,
                lowest: 30,
                missed: { below: 10 },
              },
            ],
          },
          watched({}),
          watched({ changes: 2 }),
          watched({ incomplete: true }),
          watched({ not_on_record: true }),
          { path: "trigger/6", platform: "sun" },
          { path: "trigger/7", platform: "state", enabled: false },
        ],
        rests_on: ["recorder_state", "configuration"],
      },
    ]),
  );
  assert.deepEqual(read(story).rows, [
    "None of its triggers started it.",
    "  Hallway motion did not change to Detected.",
    "  Hallway lux did not go above 100 lx. The highest was 88.5 lx. Hallway lux did not go below 10 lx. The lowest was 30 lx.",
    "  Hallway motion did not change.",
    "  Hallway motion changed 2 times. The records do not say why that did not start it.",
    "  Hallway motion changed too often to read all of it. The records do not say why that did not start it.",
    "  Hallway motion is not on record, so what it did is not known.",
    "  Its trigger of the type Sun did not start it. Spook cannot look back at what that waited for.",
    "  Its trigger of the type State is disabled in the YAML.",
  ]);
  assert.equal(story.rows[0].rows![0].line?.path, "trigger/0");
});

test("a trigger that fired while it was off is no riddle", () => {
  assert.deepEqual(
    rows(
      { finding: "was_off", start: at("20:00:00"), end: at("23:00:00") },
      { finding: "never_triggered", triggers: [watched({ changes: 2 })] },
    ).slice(1),
    ["None of its triggers started it.", "  Hallway motion changed 2 times."],
  );
});

test("what is not kept is said, and never read as that it did not run", () => {
  assert.deepEqual(
    read(
      tellWhyNot(
        whyNotFacts(
          [
            { finding: "ran_without_trace", when: at("22:00:00"), runs: 2 },
            { finding: "no_action_starts" },
            { finding: "no_runs_seen" },
            { finding: "no_traces" },
            {
              finding: "traces_do_not_reach_back",
              oldest_trace: at("21:00:00"),
              runs_without_trace_at_least: 3,
            },
          ],
          { limits: ["findings_cut", "window_cut"], left_out: true },
        ),
      ),
    ),
    {
      heading: "Hallway lighting",
      rows: [
        "It did run 2 times, the last at 10:00 PM. The steps of that are not kept.",
        "It did not start its actions. Whether a trigger happened and a condition said no is not known.",
        "There is no kept run of this time, so whether it did run is not known.",
      ],
      notes: [
        "The recorder is told to leave Hallway lighting out.",
        "Only the most recent ones are shown.",
        "The recorder keeps nothing from before that, so it starts there.",
        "Home Assistant keeps no runs of this automation.",
        "The oldest kept run is from 9:00 PM. Before that, a condition that said no is not on record.",
        "It did run at least 3 times before that.",
        "The recorder keeps 10 days.",
      ],
    },
  );
});

test("an automation that is not loaded, and a moment nobody kept", () => {
  const told = (problem: string, more = {}) => {
    const { rows, notes } = read(
      tellWhyNot(whyNotFacts([], { problem, ...more })),
    );
    return [...rows, ...notes];
  };
  assert.deepEqual(told("not_loaded"), [
    "Home Assistant has not loaded this automation, so it cannot run. Its YAML can hold a mistake, or it is disabled.",
  ]);
  assert.deepEqual(told("not_kept"), [
    "That is from before what the recorder keeps.",
    "The recorder keeps 10 days.",
  ]);
  assert.deepEqual(told("no_window"), ["That moment has not been there yet."]);
});

test("an answer without its times or findings is not told", () => {
  const facts = whyNotFacts([]);
  const parse = (more: Fact) =>
    whyNotAnswer({ ...facts, ...more }, "automation.lighting");
  assert.throws(() => parse({ window: undefined }), /cannot read/);
  assert.throws(() => parse({ findings: undefined }), /cannot read/);
  assert.deepEqual(parse({}).findings, []);
});
