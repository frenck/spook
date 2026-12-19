import assert from "node:assert/strict";
import test from "node:test";
import { actionCatalog } from "../../../src/editor/home/action-catalog.ts";

test("actions come from the connected home, sorted by ID with optional metadata", () => {
  assert.deepEqual(
    actionCatalog({
      script: { evening_2: {} },
      light: {
        turn_on: {
          name: "Turn on",
          description: "Turns a light on.",
          fields: {},
        },
        turn_off: { name: " ", description: false },
      },
    }),
    [
      { id: "light.turn_off" },
      {
        id: "light.turn_on",
        name: "Turn on",
        description: "Turns a light on.",
      },
      { id: "script.evening_2" },
    ],
  );
});

test("ignore malformed responses and entries without losing valid siblings", () => {
  for (const input of [undefined, null, "light", [{ turn_on: {} }]]) {
    assert.deepEqual(actionCatalog(input), []);
  }
  assert.deepEqual(
    actionCatalog({
      "bad.domain": { turn_on: {} },
      switch: [{}],
      fan: null,
      light: { "bad action": {}, toggle: {}, turn_off: [], turn_on: null },
    }),
    [{ id: "light.toggle" }],
  );
});
