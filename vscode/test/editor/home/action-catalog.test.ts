import assert from "node:assert/strict";
import test from "node:test";

import {
  actionCatalog,
  knownActions,
} from "../../../src/editor/home/action-catalog.ts";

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

test("action checks allow empty domains and optional service descriptions", () => {
  assert.deepEqual(
    knownActions({ script: {}, light: { turn_on: {}, turn_off: {} } }),
    new Set(["light.turn_on", "light.turn_off"]),
  );
});

test("never report missing actions from an empty or partially readable catalog", () => {
  const valid = { light: { turn_on: {} } };
  for (const services of [
    null,
    undefined,
    [],
    {},
    { script: {} },
    { ...valid, switch: [] },
    { ...valid, "bad.domain": {} },
    { ...valid, fan: { turn_off: null } },
    { ...valid, fan: { "bad action": {} } },
    { ...valid, fan: { turn_on: [] } },
  ])
    assert.equal(knownActions(services), undefined);
});
