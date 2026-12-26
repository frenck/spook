import assert from "node:assert/strict";
import test from "node:test";

import { render } from "../../../src/editor/drafts/draft.ts";
import {
  decide,
  hallway,
  practiceRemote,
  practiceRun,
  practiceText,
} from "../../../src/editor/practice/hallway.ts";
import { recordedRun, runs } from "../../../src/editor/runs/trace-data.ts";

const lux = "sensor.hallway_illuminance";
const motion = "binary_sensor.hallway_motion";
const numeric = { condition: "numeric_state", entity_id: lux };
const state = { condition: "state", entity_id: motion };

test("the practice home answers with its fixed values", () => {
  assert.equal(decide({ ...numeric, above: 20 }), false);
  assert.equal(decide({ ...numeric, below: 20 }), true);
  assert.equal(decide({ ...numeric, above: 10, below: 20 }), true);
  // Both bounds are strict, like in Home Assistant.
  assert.equal(decide({ ...numeric, below: 12 }), false);

  assert.equal(decide({ ...state, state: "on" }), true);
  assert.equal(decide({ ...state, state: ["off", "unknown"] }), false);

  const both = { ...state, entity_id: [motion, "light.hallway"], state: "on" };
  assert.equal(decide(both), false);
  assert.equal(decide({ ...both, match: "any" }), true);
});

test("the practice home does not answer what it cannot know", async () => {
  const unknown = [
    undefined,
    "{{ true }}",
    { condition: "sun", after: "sunset" },
    { ...numeric, entity_id: "sensor.kitchen", below: 20 },
    { ...numeric, below: "sensor.kitchen" },
    { ...numeric, below: 20, attribute: "raw" },
    { ...numeric, below: 20, value_template: "{{ 1 }}" },
    { ...state, state: "on", for: "00:05:00" },
    { ...state, state: "input_select.mode" },
    { ...state, state: "on", enabled: false },
    { ...state, entity_id: [motion, "light.kitchen"], state: "on" },
  ];

  for (const condition of unknown) {
    assert.equal(decide(condition), undefined, JSON.stringify(condition));
    await practiceRemote.client.subscribe(
      "subscribe_condition",
      { condition },
      () => assert.fail("It answered something it cannot know"),
    );
  }
  await assert.rejects(
    practiceRemote.client.request("call_service", { domain: "light" }),
  );
});

test("the recorded run shows the same bug as the draft, with what it compared", () => {
  const history = runs([practiceRun()], hallway.domain, hallway.key);
  assert.equal(history.length, 1);
  assert.equal(history[0].outcome, "Conditions not met");

  const recording = recordedRun(
    practiceRun(),
    hallway.domain,
    hallway.key,
    history[0].id,
  )!;
  // The comparison with the draft then shows the fix and nothing else.
  assert.equal(render(recording.config), practiceText());
  assert.match(practiceText(), /Practice\. This is not a real home/);
  assert.match(practiceText(), /above: 20/);
  assert.deepEqual(
    recording.steps.map(({ path, outcome, detail }) => [path, outcome, detail]),
    [
      ["trigger/0", "Triggered", undefined],
      ["condition/0", "Not passed", undefined],
      ["condition/0/entity_id/0", "Not passed", "Value 12 · expected above 20"],
    ],
    "The run stops at the condition. Nothing says that the light went on.",
  );
});
