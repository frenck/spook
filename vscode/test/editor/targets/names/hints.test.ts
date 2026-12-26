import assert from "node:assert/strict";
import test from "node:test";

import { nameHints } from "../../../../src/editor/targets/names/hints.ts";
import { targetReferences } from "../../../../src/editor/targets/target-references.ts";

const names: Record<string, string> = {
  abc123: "Hallway sensor",
  "light.kitchen_ceiling": "Kitchen Ceiling",
  "light.hue_3": "Bed lamp",
  "light.hue_7": "Ceiling",
  "light.ceiling_2": "Ceiling",
  "light.attic_ceiling": "Ceiling",
  living_room: "Living room",
  "light.long": "A name that goes on and on until nobody reads it",
};
// Where the ones are that share their name with another one.
const places: Record<string, string> = {
  "light.hue_7": "Kitchen",
  "light.ceiling_2": "Kitchen",
  "light.attic_ceiling": "Attic",
};
const registry = {
  lookup: (_: string, id: string) =>
    names[id] ? { name: names[id] } : undefined,
  placeOfNamesake: (_: string, id: string) => places[id],
};

function hints(target: string) {
  const text = `sequence:
  - action: light.turn_on
    target:
      ${target}
`;
  return nameHints(text, targetReferences(text, "script"), registry).map(
    ({ end, label }) => {
      const line = text.slice(text.lastIndexOf("\n", end - 1) + 1, end);
      return line.trim() + " → " + label;
    },
  );
}

test("an ID that says nothing gets a name behind it", () => {
  assert.deepEqual(hints("device_id: abc123"), [
    "device_id: abc123 → Hallway sensor",
  ]);
  assert.deepEqual(hints('entity_id: "light.hue_3"'), [
    'entity_id: "light.hue_3" → Bed lamp',
  ]);
});

test("an ID that says its name, or has none, stays as it is", () => {
  assert.deepEqual(hints("entity_id: [light.kitchen_ceiling, light.x]"), []);
  assert.deepEqual(hints("area_id: living_room"), []);
});

test("a name that more of them have gets the room it is in", () => {
  assert.deepEqual(hints("entity_id: light.hue_7"), [
    "entity_id: light.hue_7 → Ceiling · Kitchen",
  ]);
  assert.deepEqual(hints("entity_id: light.ceiling_2"), [
    "entity_id: light.ceiling_2 → Kitchen",
  ]);
  assert.deepEqual(hints("entity_id: light.attic_ceiling"), []);
});

test("a long name is cut", () => {
  const [hint] = hints("entity_id: light.long");
  assert.match(hint, /→ A name that goes on and on until nobody…$/);
});
