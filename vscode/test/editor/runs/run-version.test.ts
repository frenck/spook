import assert from "node:assert/strict";
import test from "node:test";

import { anotherVersion } from "../../../src/editor/runs/run-version.ts";

const saved = {
  alias: "Hall",
  triggers: [{ trigger: "state", entity_id: "light.hall" }],
  conditions: [],
  actions: [{ action: "light.turn_on", data: { brightness: 10 } }],
};
const ran = (config: unknown, more = {}) => ({ config, ...more });

test("the same automation in other words is the same version", () => {
  assert.equal(anotherVersion(ran(saved), saved), false);
  assert.equal(
    anotherVersion(
      ran({
        id: "42",
        alias: "Hallway",
        description: "Old",
        trace: { stored_traces: 5 },
        trigger: { platform: "state", entity_id: "light.hall" },
        condition: [],
        action: { service: "light.turn_on", data: { brightness: 10 } },
      }),
      saved,
    ),
    false,
  );
});

test("another step, order or setting is another version", () => {
  for (const change of [
    { actions: [{ action: "light.turn_off" }] },
    { actions: [...saved.actions, { delay: 1 }] },
    { mode: "restart" },
    { triggers: [] },
  ])
    assert.equal(anotherVersion(ran({ ...saved, ...change }), saved), true);
});

test("older words deep in the steps are the same version", () => {
  const steps = (action: string, trigger: string) => [
    {
      if: [{ condition: "state", entity_id: "light.hall", state: "on" }],
      then: [{ [action]: "light.turn_off" }],
      else: { choose: [{ conditions: [], sequence: [{ [action]: "a.b" }] }] },
    },
    { parallel: [[{ [action]: "a.b" }], { sequence: [{ [action]: "a.c" }] }] },
    { repeat: { count: 2, sequence: { [action]: "a.b" } } },
    { wait_for_trigger: { [trigger]: "state", entity_id: "light.hall" } },
  ];
  const triggers = (trigger: string) => [
    { triggers: [{ [trigger]: "state", entity_id: "light.hall" }] },
  ];
  assert.equal(
    anotherVersion(
      ran({
        trigger: triggers("platform"),
        action: steps("service", "platform"),
      }),
      { triggers: triggers("trigger"), actions: steps("action", "trigger") },
    ),
    false,
  );
});

test("a name that somebody made up is not an older word", () => {
  const says = (key: string) => ({ [key]: "x" });
  for (const make of [
    (key: string) => ({
      actions: [{ event: "hello", event_data: says(key) }],
    }),
    (key: string) => ({ actions: [{ action: "a.b", data: says(key) }] }),
    (key: string) => ({ actions: [{ variables: says(key) }] }),
    (key: string) => ({
      triggers: [{ trigger: "event", event_data: says(key) }],
    }),
    (key: string) => ({ variables: says(key) }),
  ])
    assert.equal(
      anotherVersion(ran(make("service")), make("action")),
      true,
      JSON.stringify(make("service")),
    );

  const filled = (key: string) => ({
    use_blueprint: { path: "hall.yaml", input: says(key) },
  });
  assert.equal(
    anotherVersion(
      ran({}, { blueprint_inputs: filled("platform") }),
      filled("trigger"),
    ),
    true,
  );
});

test("a script compares its sequence", () => {
  const script = { sequence: [{ action: "light.turn_on" }] };
  assert.equal(
    anotherVersion(ran({ sequence: { service: "light.turn_on" } }), script),
    false,
  );
  assert.equal(anotherVersion(ran({ sequence: [] }), script), true);
});

test("a blueprint compares what was filled in, not what became of it", () => {
  const filled = (lux: number) => ({
    alias: "Hall",
    use_blueprint: { path: "hall.yaml", input: { lux } },
  });
  const run = (lux: number) => ran(saved, { blueprint_inputs: filled(lux) });
  assert.equal(anotherVersion(run(5), filled(5)), false);
  assert.equal(anotherVersion(run(5), filled(6)), true);
  assert.equal(anotherVersion(run(5), saved), true);
  assert.equal(anotherVersion(ran(saved), filled(5)), true);
});

test("a run without a configuration says nothing", () => {
  assert.equal(anotherVersion(undefined, saved), false);
  assert.equal(anotherVersion(ran(null), saved), false);
});
