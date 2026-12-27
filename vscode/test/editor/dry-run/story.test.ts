import assert from "node:assert/strict";
import test from "node:test";

import type { DryRunQuestion } from "../../../src/editor/dry-run/facts.ts";
import {
  aboutText,
  type DryRunStory,
  runStory,
  shortList,
} from "../../../src/editor/dry-run/story.ts";
import {
  home,
  known,
  lines,
  pretending,
  type Raw,
  runAnswer,
  turnsOn,
} from "./told.ts";

const config = {
  alias: "Hallway light on motion",
  conditions: [
    { condition: "numeric_state", entity_id: "sensor.lux", below: 20 },
  ],
  actions: [
    { action: "light.turn_on", target: { entity_id: "light.hallway" } },
    { delay: { minutes: 2 } },
  ],
};
const darkEnough: Raw = {
  result: true,
  checked: [
    {
      path: "condition/0",
      condition: "numeric_state",
      result: true,
      saw: {
        value: { entity_id: "sensor.lux", state: 12, wanted_state_below: 20 },
      },
    },
  ],
};

function story(
  run: Raw,
  more: Raw = {},
  question?: Partial<DryRunQuestion>,
): DryRunStory {
  const answer = runAnswer(run, more);
  return runStory(answer, config, known(answer).speak, pretending(question));
}
const told = (one: DryRunStory) => one.rows.map(lines);

test("a run reads step by step, with what it saw and what it would change", () => {
  const one = story({
    conditions: darkEnough,
    steps: [
      turnsOn("action/0"),
      { kind: "delay", path: "action/1", delay: 120, waits: true },
    ],
  });
  assert.equal(one.result, "This would change Hallway light.");
  const [condition, light, wait] = told(one);
  assert.match(
    condition.join(" "),
    /^Condition passes.*Hallway light level.*12.*20/,
  );
  assert.deepEqual(light, ["Would turn on Hallway light.", "It is off now."]);
  assert.match(wait[0], /^Would wait 2 minutes\.$/);
  assert.match(wait[1], /Things can change while it waits\.$/);
  assert.deepEqual(
    one.rows.map(({ line }) => line),
    [{ step: "condition/0" }, { step: "action/0" }, { step: "action/1" }],
  );
});

test("an action says what it is called with, also when that says how bright", () => {
  const bright = {
    ...turnsOn("action/0"),
    data: { value: { brightness_pct: 100 } },
    entities: [
      {
        entity_id: "light.hallway",
        is: "changes",
        changes: [
          { what: "state", from: "off", to: "on" },
          { what: "brightness", from: null, to: 255 },
        ],
      },
    ],
  };
  assert.deepEqual(told(story({ steps: [bright] })), [
    [
      "Would turn on Hallway light.",
      "It is off now.",
      "With brightness_pct: 100",
    ],
  ]);

  const pretended = story(
    { steps: [bright] },
    {},
    { assume: { "light.hallway": { state: "off" } } },
  );
  assert.equal(told(pretended)[0][1], "Now: off (pretended).");
});

test("after a wait, the first sentence has what may change, and why is told once", () => {
  const maybe = (path: string, id: string): Raw => ({
    ...turnsOn(path, id),
    entities: [
      {
        entity_id: id,
        is: "unknown",
        why: { code: "step_waits", facts: { step: "action/1" } },
      },
    ],
  });
  const delay = (path: string): Raw => ({
    kind: "delay",
    path,
    delay: 120,
    waits: true,
  });
  const one = story({
    steps: [
      turnsOn("action/0"),
      delay("action/1"),
      maybe("action/2", "light.stairs"),
      delay("action/3"),
      maybe("action/4", "light.stairs"),
    ],
  });
  assert.equal(
    one.result,
    "This would change Hallway light. Whether this would change Stairs light is not known.",
  );

  const [, wait, stairs, again, stairsAgain] = told(one);
  assert.equal(wait.length, 2);
  assert.equal(again.length, 1);
  assert.equal(stairs.length, 3);
  assert.deepEqual(stairsAgain, stairs.slice(0, 2));
});

test("a run that changes nothing says why", () => {
  const already = {
    ...turnsOn("action/0", "light.stairs"),
    entities: [{ entity_id: "light.stairs", is: "already" }],
  };
  const quiet = story({
    changes: "nothing",
    steps: [already],
    looked_at: [{ step: "action/0", entity_id: "light.stairs", value: "on" }],
  });
  assert.equal(
    quiet.result,
    "This would change nothing, because everything is so already.",
  );
  assert.deepEqual(told(quiet), [["Stairs light is on already."]]);

  const stopped = story({
    changes: "nothing",
    conditions: {
      result: false,
      checked: [{ path: "condition/0", condition: "state", result: false }],
    },
    end: { how: "condition_failed", at: "condition/0" },
  });
  assert.equal(
    stopped.result,
    "This would change nothing, because a condition does not pass.",
  );
  assert.deepEqual(told(stopped), [
    [
      "Condition does not pass.",
      "Hallway light level: 12 lx.",
      "It has to be below 20 lx.",
    ],
  ]);

  assert.equal(
    story({ changes: "nothing" }).result,
    "This would change nothing, because no step changes something.",
  );
});

test("where what is known ends, the answer says so and stops", () => {
  const why = { code: "parallel_not_walked", facts: {} };
  const one = story({
    changes: "something",
    steps: [turnsOn("action/0")],
    end: { how: "cannot_tell", at: "action/1", why },
    unsure: [why],
  });
  assert.equal(
    one.result,
    "This would change Hallway light. What it does after that is not known.",
  );
  assert.equal(
    told(one).at(-1)![0],
    "From here on Spook does not know what happens.",
  );
  assert.deepEqual(one.rows.at(-1)!.line, { step: "action/1" });
  assert.deepEqual(one.notes, [], "why is told at the step, and not again");

  // Not known is not the same as nothing.
  assert.equal(
    story({ changes: "unknown" }).result,
    "Whether this would change something is not known.",
  );
});

test("an error and a condition halfway are where the run ends", () => {
  const failed = story({
    steps: [turnsOn("action/0")],
    end: {
      how: "error",
      at: "action/0",
      error: { code: "action_not_found", facts: { action: "light.boo" } },
    },
  });
  assert.match(failed.result, /It would stop with an error\.$/);
  assert.equal(failed.rows.length, 1, "it is told at the step it goes wrong");
  assert.match(told(failed)[0].join(" "), /stop with an error.*light\.boo/);

  const halfway = story({
    steps: [
      turnsOn("action/0"),
      {
        kind: "condition",
        path: "action/1",
        checked: [{ path: "action/1", condition: "state", result: false }],
      },
    ],
    end: { how: "condition_failed", at: "action/1" },
  });
  assert.match(halfway.result, /It would stop at a condition\.$/);
  assert.match(told(halfway)[1].join(" "), /The steps after this are not done/);
});

test("what is pretended says so in words, wherever it is read", () => {
  const run = {
    steps: [turnsOn("action/0")],
    looked_at: [
      {
        step: "action/0",
        entity_id: "light.hallway",
        value: "off",
        pretended: true,
        now: "on",
      },
    ],
  };
  const really = story(run);
  const pretended = story(run, {}, { assume: { "light.hallway": "off" } });
  assert.doesNotMatch(told(really).flat().join(" "), /pretended/);
  assert.match(told(pretended).flat().join(" "), /pretended/);

  assert.equal(
    aboutText("21:14", 0, undefined),
    "With your home as it is at 21:14. Nothing was switched.",
  );
  assert.equal(
    aboutText("21:14", 1, undefined),
    "With your home as it is at 21:14, and 1 pretended value. Nothing was switched.",
  );
  assert.match(aboutText("21:14", 0, "23:00"), /^[^.]*pretended time: 23:00\./);
  assert.match(aboutText("21:14", 2, "23:00"), /2 pretended values.*23:00/);
});

test("a disabled step is skipped, and a blueprint has no line to go to", () => {
  const disabled = story({
    changes: "nothing",
    steps: [{ kind: "call_service", path: "action/0", skipped: "disabled" }],
  });
  assert.match(told(disabled)[0][0], /^Disabled, so skipped: /);

  const answer = story(
    { steps: [turnsOn("action/0")] },
    { blueprint: "frenck/hallway.yaml" },
  );
  assert.equal(answer.rows[0].line, undefined);
  assert.match(answer.notes.join(" "), /blueprint/);
});

test("a real answer of everything there is has no gap in its sentences", () => {
  const { answers } = home;
  for (const name of ["everything", "at_another_time", "a_script"]) {
    const answer = runAnswer({}, answers[name]);
    const one = runStory(answer, {}, known(answer).speak, pretending());
    const all = [one.result, ...told(one).flat(), ...one.notes];
    for (const line of all)
      assert.doesNotMatch(line, /\{\d\}|undefined|\[object|NaN/, name);
    assert.equal(new Set(one.notes).size, one.notes.length);
  }
});

test("a long list of names stays a sentence", () => {
  assert.equal(shortList(["a", "b", "c", "d"]), "a, b, c, and d");
  assert.equal(shortList(["a", "b", "c", "d", "e"]), "a, b, c, and 2 more");
});
