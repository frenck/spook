import assert from "node:assert/strict";
import test from "node:test";

import { ownText } from "../../../../src/editor/blueprints/own/text.ts";
import { parseDraft } from "../../../../src/editor/drafts/draft.ts";

const filled = {
  triggers: [{ trigger: "state", entity_id: "binary_sensor.hall" }],
  actions: [
    { action: "light.turn_on", target: { entity_id: ["light.a", "light.b"] } },
    { variables: { text: "{{ states('light.a') ~ !input }}" } },
  ],
  mode: "restart",
  max_exceeded: "silent",
};

const text = `alias: Hall
# Only at night
description: ""
use_blueprint:
  path: hall/motion.yaml # from the forum
  input:
    motion: binary_sensor.hall

# What is mine
variables:
  mine: 1 # stays
`;

test("only the lines of the blueprint are replaced, with what it does", () => {
  const whole = {
    alias: "Hall",
    description: "",
    variables: { mine: 1 },
    ...filled,
  };
  const own = ownText(text, "automation", whole);
  assert.deepEqual(parseDraft(own.next, "automation"), whole);
  assert.equal(
    text.slice(0, own.start) + own.text + text.slice(own.end),
    own.next,
  );
  assert.ok(
    own.next.startsWith('alias: Hall\n# Only at night\ndescription: ""'),
  );
  assert.ok(
    own.next.endsWith("\n\n# What is mine\nvariables:\n  mine: 1 # stays\n"),
  );
  assert.deepEqual(own.comments, ["# from the forum"]);
});

test("what somebody set next to the blueprint wins, and is there once", () => {
  const mine = "alias: Hall\nmode: queued\nuse_blueprint: {path: hall.yaml}\n";
  const whole = { alias: "Hall", ...filled, mode: "queued" };
  const { next } = ownText(mine, "automation", whole);
  assert.deepEqual(parseDraft(next, "automation"), whole);
  assert.equal(next.match(/^mode:/gm)?.length, 1);
});

test("a script keeps its fields", () => {
  const script = `alias: Notify
use_blueprint:
  path: say.yaml
fields:
  who: {}
`;
  const whole = {
    alias: "Notify",
    fields: { who: {} },
    sequence: [{ action: "notify.send_message" }],
  };
  const { next } = ownText(script, "script", whole);
  assert.deepEqual(parseDraft(next, "script"), whole);
});

test("Windows line ends stay", () => {
  const whole = {
    alias: "Hall",
    description: "",
    variables: { mine: 1 },
    ...filled,
  };
  const { next } = ownText(text.replaceAll("\n", "\r\n"), "automation", whole);
  assert.doesNotMatch(next, /[^\r]\n/);
});

test("a draft on one line is written again, with its name first", () => {
  const line = "{use_blueprint: {path: hall.yaml}, alias: Hall}\n";
  const whole = { ...filled, alias: "Hall" };
  const own = ownText(line, "automation", whole);
  assert.ok(own.next.startsWith("alias: Hall\n"));
  assert.deepEqual(parseDraft(own.next, "automation"), whole);
  assert.deepEqual([own.start, own.end], [0, line.length]);
});

test("a value the home sends differently is what counts", () => {
  // The blueprint overwrites nothing, but the home can still read it as more.
  const mine =
    "alias: Hall\nvariables: {a: 1}\nuse_blueprint: {path: a.yaml}\n";
  const whole = { alias: "Hall", variables: { a: 1, b: 2 }, ...filled };
  const { next } = ownText(mine, "automation", whole);
  assert.deepEqual(parseDraft(next, "automation"), whole);
});
