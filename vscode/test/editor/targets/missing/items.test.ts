import assert from "node:assert/strict";
import test from "node:test";

import { otherMentions } from "../../../../src/editor/targets/missing/edits.ts";
import { missingItems } from "../../../../src/editor/targets/missing/items.ts";
import { targetReferences } from "../../../../src/editor/targets/target-references.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";

test("disabled things are there, and places come before entities", () => {
  const text = `actions:
  - action: light.turn_on
    target:
      entity_id: [light.off, light.b, light.a, light.b]
      floor_id: attic
      area_id: attic
      device_id: [none, abc]
`;
  const registry = targetRegistry({
    entities: [{ id: "light.off", disabled: true }],
    devices: [],
    areas: [],
    floors: [],
    labels: [],
  });
  const items = missingItems(
    { refs: targetReferences(text, "automation") },
    { registry, states: new Map() },
    { lookup: () => undefined },
  );
  assert.deepEqual(
    items.map(({ kind, id, refs }) => [kind, id, refs.length]),
    [
      ["device", "abc", 1],
      ["area", "attic", 1],
      ["floor", "attic", 1],
      ["entity", "light.b", 2],
      ["entity", "light.a", 1],
    ],
  );
});

test("mentions are whole IDs, and the ID of a place is just a word", () => {
  const item = (kind: "entity" | "area", id: string) => ({
    item: { kind, id, refs: [], templates: [] },
    id: "new",
  });
  const text =
    "# light.old, light.old_two\n{{ states.light.old.state }} nightlight.old office";
  assert.equal(otherMentions(text, [item("entity", "light.old")]), 2);
  assert.equal(otherMentions(text, [item("area", "office")]), 0);
});
