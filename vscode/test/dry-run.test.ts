import assert from "node:assert/strict";
import test from "node:test";
import { triggerChoices, prediction } from "../src/editor/dry-run.ts";

test("grouped and disabled triggers preserve the Home Assistant index", () => {
  const choices = triggerChoices({
    triggers: [
      { trigger: "event", enabled: false },
      {
        triggers: [
          {
            trigger: "state",
            alias: "Motion",
            entity_id: "binary_sensor.motion",
            to: "on",
          },
          { trigger: "time" },
        ],
      },
    ],
  });
  assert.deepEqual(
    choices.map((c) => [c.index, c.label]),
    [
      [1, "Motion"],
      [2, "time"],
    ],
  );
  assert.match(choices[0].description, /binary_sensor.motion/);
  assert.equal(triggerChoices({ trigger: { platform: "time" } })[0].index, 0);
  assert.deepEqual(triggerChoices({}), []);
});

test("prediction separates conditions, calls, state usage and private text", () => {
  const result = prediction({
    ends: "finished",
    conditions: { checked: [{ path: "condition/0", result: true }] },
    steps: [
      {
        call: "light.turn_on",
        path: "action/0",
        entities: { "light.hall": "changes" },
        data: { brightness_pct: 10, message: "private" },
      },
    ],
    assume: { read: ["sensor.lux"], not_found: ["sensor.missing"] },
  });
  assert.equal(result.rows[0].label, "Condition passed");
  assert.equal(result.rows[1].path, "action/0");
  assert.match(result.rows[1].detail!, /light.hall · brightness_pct = 10/);
  assert.ok(!JSON.stringify(result.rows).includes("private"));
  assert.equal(result.usage("sensor.lux"), "Used");
  assert.equal(result.usage("sensor.missing"), "Entity missing");
  assert.equal(result.usage("sensor.other"), "Unused");
});

test("distinguish an unknown outcome, blocked condition and a broken response", () => {
  const unknown = prediction({
    ends: "cannot_tell",
    steps: [],
    why: "Missing state",
    at: "action/0",
    trigger: { not_given: ["to_state"] },
  });
  assert.equal(unknown.title, "Inconclusive");
  assert.equal(unknown.rows[0].path, "action/0");
  assert.match(unknown.rows[1].label, /to_state/);
  assert.equal(
    prediction({ ends: "condition_failed", steps: [] }).title,
    "Condition not met",
  );
  for (const invalid of [
    {},
    null,
    { ends: "new", steps: [] },
    { ends: "finished", steps: [null] },
  ])
    assert.throws(() => prediction(invalid));
});
