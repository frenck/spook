import assert from "node:assert/strict";
import test from "node:test";

import {
  needsRepair,
  targetIssues,
} from "../../../src/editor/targets/target-health.ts";
import { targetReferences } from "../../../src/editor/targets/target-references.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";

// The snapshot and restore pattern from the Home Assistant scene documentation.
const text = `alias: Flash and restore
triggers:
  - trigger: state
    entity_id: binary_sensor.door
    to: "on"
actions:
  - action: scene.create
    data:
      scene_id: before
      snapshot_entities:
        - light.window
  - action: light.turn_off
    target:
      entity_id: light.window
  - delay: "00:00:05"
  - action: scene.turn_on
    target:
      entity_id: scene.before
`;
const group = `alias: Lights that are on
triggers: []
actions:
  - action: group.set
    data:
      object_id: before
      entities: light.window
  - action: light.turn_off
    target:
      entity_id: group.before
`;

for (const [name, source] of Object.entries({ scene: text, group }))
  test("a " + name + " this automation creates is not a missing entity", () => {
    const registry = targetRegistry({
      entities: [{ id: "light.window" }, { id: "binary_sensor.door" }],
      devices: [],
      areas: [],
      floors: [],
      labels: [],
    });
    const missing = (yaml: string) =>
      targetIssues(targetReferences(yaml, "automation"), {
        registry,
        states: new Map(),
      })
        .filter(needsRepair)
        .map((issue) => issue.ref.id);
    assert.deepEqual(missing(source), []);

    // Made under another name, it is still missing.
    const other = source.replace("_id: before", "_id: after");
    assert.deepEqual(missing(other), [name + ".before"]);
  });
