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
