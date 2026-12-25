import assert from "node:assert/strict";
import test from "node:test";

import { type Fact, whyAnswer } from "../../../src/editor/why/facts.ts";
import { useDutch } from "../../dutch.ts";
import {
  at,
  changed,
  device,
  motion,
  ran,
  read,
  tellWhy,
  whyFacts,
} from "./answers.ts";

test("from the light to the motion, newest first, with the lines that did it", () => {
  const story = tellWhy(whyFacts([changed, ran, motion], device));
  assert.deepEqual(read(story), {
    heading: "Hallway light is on, since 11:14 PM",
    rows: [
      "Turned on by the automation Hallway lighting.",
      "That automation ran because Hallway motion changed to Detected at 11:14 PM.",
      "The device itself, or somebody at the device.",
    ],
    notes: [],
  });
  assert.deepEqual(
    story.rows.map((row) => row.line),
    [
      {
        id: "automation.lighting",
        key: "187",
        path: "action/0",
        runId: "run",
      },
      {
        id: "automation.lighting",
        key: "187",
        path: "trigger/0",
        runId: "run",
      },
      undefined,
    ],
  );
  assert.deepEqual(story.rows[1].text[1], {
    id: "binary_sensor.motion",
    name: "Hallway motion",
  });
});

test("the times are those of the home", () => {
  const story = tellWhy(whyFacts([changed], device), {
    timeZone: "America/New_York",
  });
  assert.match(read(story).heading, /since 5:14 PM$/);
});

test("where the chain stops, it says what is known of why", () => {
  const own = { ...device, entity_id: "light.hallway" };
  const ends: [Fact, string][] = [
    [{ kind: "person", called: "Anna", system: false }, "Anna asked for it."],
    [
      { kind: "person", called: null },
      "Somebody asked for it, with an account that no longer exists.",
    ],
    [
      { kind: "person", called: "Supervisor", system: true },
      "The system account Supervisor asked for it.",
    ],
    [own, "The device itself, or somebody at the device."],
    [
      { ...own, has_device: false },
      "It changed by itself or through its integration. Who or what did it is not on record.",
    ],
    [
      { kind: "integration" },
      "An action was called without anybody signed in, like by an integration. Which one is not on record.",
    ],
    [
      { kind: "home_assistant_started", when: at("23:13:00") },
      "Home Assistant started at 11:13 PM and set it up. Whether this came from the device or from before is not on record.",
    ],
    [
      { kind: "home_assistant_started" },
      "Home Assistant set it up when it started.",
    ],
    [
      { kind: "reload", when: at("23:13:00"), reload: "template.reload" },
      "There was a reload at 11:13 PM, with template.reload, and that sets it up again. Whether this came from the device or from before is not on record.",
    ],
    [
      { kind: "set_up_again" },
      "It was gone for a while, and then it was set up again.",
    ],
    [
      { kind: "back_from_unavailable" },
      "It came back after it was unavailable. The records do not say whether the device or its integration did that.",
    ],
    [
      { kind: "not_loaded" },
      "Its integration is not loaded, so it is unavailable.",
    ],
    [
      { kind: "records_gone" },
      "The records stop here. What came before this is not known.",
    ],
    [{ kind: "loop" }, "From here the records only point back at themselves."],
    [
      { kind: "depth_limit" },
      "There is more before this. Spook stops looking here.",
    ],
    [{ kind: "something new" }, "What came before this is not known."],
  ];
  for (const [end, sentence] of ends)
    assert.deepEqual(read(tellWhy(whyFacts([changed], end))).rows, [sentence]);
});

test("an unavailable entity is no answer about its device", () => {
  const story = read(
    tellWhy(
      whyFacts([{ ...changed, to: "unavailable" }], {
        ...device,
        entity_id: "light.hallway",
      }),
    ),
  );
  assert.equal(story.heading, "Hallway light: Unavailable, since 11:14 PM");
  assert.deepEqual(story.rows, [
    "Its integration could not reach it, or marked it as unavailable. Why is not on record.",
  ]);
});

test("a group names itself, and a script is started by its automation", () => {
  const story = tellWhy(
    whyFacts(
      [
        changed,
        {
          ...ran,
          step: "script",
          entity_id: "script.evening",
          item_id: "evening",
          at_step: "sequence/2",
          trigger: undefined,
          through: { entity_id: "light.downstairs" },
        },
        ran,
      ],
      { kind: "trigger" },
    ),
  );
  assert.deepEqual(read(story).rows, [
    "Turned on by the script Evening. That was asked of Downstairs, which it is a part of.",
    "It was started by the automation Hallway lighting.",
    "That automation ran on its own trigger, of the type state.",
  ]);
  assert.equal(story.rows[0].line?.path, "sequence/2");
  assert.equal(story.rows[2].line?.path, "trigger/0");
});

test("a run is only as sure as what is kept of it", () => {
  const rows = (run: Fact) =>
    read(tellWhy(whyFacts([changed, { ...ran, ...run }]))).rows;
  assert.deepEqual(
    rows({ action: "light.toggle" }),
    [
      "Changed by the automation Hallway lighting, with the action light.toggle.",
    ],
    "a toggle is not said to have turned it on",
  );
  const unsure = { action: undefined, at_step: undefined };
  assert.deepEqual(rows({ ...unsure, rests_on: ["recorder_event"] }), [
    "Changed during a run of the automation Hallway lighting. The steps of that run are not kept.",
  ]);
  assert.deepEqual(rows({ ...unsure, calls: 3 }), [
    "Changed during a run of the automation Hallway lighting. It called 3 actions before this, and the record does not say which one did it.",
  ]);
  assert.deepEqual(rows(unsure), [
    "Changed during a run of the automation Hallway lighting. The record of that run does not say which step did it.",
  ]);
  assert.deepEqual(
    rows({ entity_id: undefined, called: "Old one", at_step: undefined }),
    [
      "Turned on by the automation Old one. That automation is no longer there. The record of that run does not say which step did it.",
    ],
  );

  const { line, run } = tellWhy(whyFacts([changed, { ...ran, ...unsure }]))
    .rows[0];
  assert.equal(line, undefined);
  assert.equal(run?.runId, "run", "the run itself can still be opened");
});

test("events, actions and what happened at the same moment", () => {
  const rows = (...links: Fact[]) =>
    read(tellWhy(whyFacts([changed, ...links]))).rows;
  assert.deepEqual(
    rows(ran, {
      step: "event",
      event_type: "doorbell",
      when: at("23:14:03"),
    }).slice(1),
    ["That automation ran because of the event doorbell at 11:14 PM."],
  );
  assert.deepEqual(
    rows({ step: "event", event_type: "doorbell", when: at("23:14:03") }),
    ["That followed the event doorbell at 11:14 PM."],
  );
  assert.deepEqual(
    rows({
      step: "action_call",
      action: "scene.turn_on",
      when: at("23:14:03"),
    }),
    ["That came with the action scene.turn_on, called at 11:14 PM."],
  );
  assert.deepEqual(rows({ ...motion, step: "same_moment" }), [
    "It follows Hallway motion, which changed to Detected at the same moment.",
  ]);
  assert.deepEqual(rows(motion), [
    "That followed Hallway motion, which changed to Detected at 11:14 PM.",
  ]);
  assert.deepEqual(rows({ ...motion, step: "attribute_change" }), [
    "That followed a change in the attributes of Hallway motion at 11:14 PM.",
  ]);
  assert.deepEqual(
    rows(ran, { ...motion, step: "attribute_change" }).slice(1),
    [
      "That automation ran because the attributes of Hallway motion changed at 11:14 PM.",
    ],
  );
});

test("a change of attributes is not a change of state", () => {
  assert.deepEqual(
    read(
      tellWhy(
        whyFacts([{ ...changed, step: "attribute_change" }], undefined, {
          limits: ["no_recorder", "attributes_only", "something new"],
        }),
      ),
    ),
    {
      heading: "Hallway light: On",
      rows: ["Its state stayed the same. Its attributes changed at 11:14 PM."],
      notes: [
        "The recorder is off or busy. This is only from how it is now and from kept runs.",
        "Without the recorder, only the last change of its attributes is known. When its state changed is not.",
      ],
    },
  );
});

test("nothing there, not kept and could not look are three answers", () => {
  const told = (problem: string, more: Fact = {}) => {
    const { rows, notes } = read(
      tellWhy(whyFacts([], undefined, { problem, ...more })),
    );
    return [...rows, ...notes];
  };
  assert.deepEqual(told("no_state"), [
    "Home Assistant has no state of it now.",
  ]);
  assert.deepEqual(told("not_on_record"), [
    "There is no change of it on record at that time.",
    "The recorder keeps 10 days.",
  ]);
  assert.deepEqual(told("not_on_record", { left_out: true }), [
    "There is no change of it on record at that time.",
    "The recorder is told to leave Hallway light out.",
  ]);
  assert.deepEqual(told("not_kept"), [
    "That is from before what the recorder keeps.",
    "The recorder keeps 10 days.",
  ]);
  assert.deepEqual(told("only_the_last_change", { keep_days: null }), [
    "The recorder is off, so only the last change is known, and that one is from after this moment.",
  ]);
  assert.match(told("too_slow")[0], /^Your home could not look it up in time/);
  assert.deepEqual(told("something new"), [
    "Spook gave an answer this extension cannot read.",
  ]);
});

test("an answer about something else, or without facts, is not told", () => {
  const facts = whyFacts([changed]);
  assert.throws(() => whyAnswer(facts, "light.other"), /cannot read/);
  assert.throws(() => whyAnswer(whyFacts([]), "light.hallway"), /cannot read/);
  assert.throws(
    () => whyAnswer({ ...facts, asked_at: "soon" }, "light.hallway"),
    /cannot read/,
  );
});

test("a name cannot make itself look like another entity", () => {
  const facts = whyFacts([changed, ran]);
  const story = tellWhy({
    ...facts,
    entities: {
      ...facts.entities,
      "automation.lighting": { name: "$(alert) {0} [x](y)", state: "on" },
    },
  });
  assert.deepEqual(story.rows[0].text, [
    "Turned on by the automation ",
    { id: "automation.lighting", name: "＄(alert) {0} [x](y)" },
    ".",
  ]);
});

test("a name keeps its place in the sentence of another language", (context) => {
  useDutch(context);
  const story = tellWhy(whyFacts([changed, ran, motion], device));
  assert.equal(story.heading, "Hallway light staat aan, sinds 23:14");
  assert.deepEqual(story.rows[1].text, [
    "Die automatisering werd uitgevoerd omdat ",
    { id: "binary_sensor.motion", name: "Hallway motion" },
    " veranderde naar Detected om 23:14.",
  ]);
});
