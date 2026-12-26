import assert from "node:assert/strict";
import test from "node:test";

import type { CompletionSource } from "../../../../src/editor/completion/source.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { namedEntities } from "../../../../src/editor/target-insertion/entity-first/named.ts";
import {
  spokenChoices,
  type SpokenQuery,
  spokenStep,
  spokenWords,
} from "../../../../src/editor/target-insertion/entity-first/steps.ts";

const lights = { entity: [{ domain: ["light"] }] };
const services = {
  light: {
    toggle: { name: "Toggle", target: lights },
    turn_off: { name: "Turn off", target: lights },
    turn_on: { name: "Turn on", target: lights },
    reload: { name: "Reload" },
  },
  cover: {
    set_position: {
      name: "Set position",
      target: { entity: [{ domain: ["cover"], supported_features: [4] }] },
      fields: { position: { required: true } },
    },
  },
};
const states = [
  { id: "light.hall", state: "on", name: "Hall lamp" },
  { id: "light.desk", state: "on", name: "Désk" },
  { id: "light.off", state: "on", name: "Hall disabled" },
  { id: "light.balcony", state: "on", name: "Off-white balcony" },
  { id: "cover.blind", state: "open", name: "Blind", supportedFeatures: 4 },
  { id: "cover.old", state: "open", name: "Old blind", supportedFeatures: 1 },
  { id: "sensor.hall", state: "5", name: "Hall temperature" },
];
const data = {
  actions: async () => ({ services, actions: [] }),
  entities: async () => states,
  targets: async () => ({
    lookup: (_: string, id: string) =>
      id === "light.off"
        ? { id, disabled: true }
        : id === "light.desk"
          ? { id, search: "Study" }
          : undefined,
  }),
} as unknown as HomeData;

// ¦ marks the cursor.
function spoken(marked: string) {
  const source = {
    text: marked.replace("¦", ""),
    start: 0,
    kind: "automation",
  } as CompletionSource;
  return spokenStep(source, marked.indexOf("¦"));
}

async function choices(step: SpokenQuery) {
  const words = spokenWords(step.query);
  if (!words) return [];
  return spokenChoices(data, words, await namedEntities(data, words), step);
}

async function choose(query: string) {
  const step = spoken("actions:\n  - " + query + "¦\n");
  assert.ok(step);
  return (await choices(step)).map(
    ({ entity, action }) => entity + " " + action,
  );
}

test("the name of an entity gives what it can do, common things first", async () => {
  assert.deepEqual(await choose("hall la"), [
    "light.hall light.turn_on",
    "light.hall light.turn_off",
    "light.hall light.toggle",
  ]);
});

test("words can be about the action, in any order", async () => {
  assert.deepEqual(await choose("hall off"), ["light.hall light.turn_off"]);
  assert.deepEqual(await choose("turn off hall"), [
    "light.hall light.turn_off",
  ]);
  assert.deepEqual(await choose("hall banana"), []);
});

test("a word in both the name and the action puts that action first", async () => {
  const [first] = await choose("balcony off");
  assert.equal(first, "light.balcony light.turn_off");
});

test("accents, rooms and IDs are found too", async () => {
  for (const query of ["desk toggle", "study toggle", "light.desk toggle"])
    assert.deepEqual(await choose(query), ["light.desk light.toggle"], query);
});

test("only what the entity supports is offered", async () => {
  assert.deepEqual(await choose("blind"), ["cover.blind cover.set_position"]);
});

test("a key someone is typing gets no entities", async () => {
  for (const query of ["", "h", "de", "del", "al"])
    assert.deepEqual(await choose(query), [], query);
});

test("the step is complete, with a stop for what is missing", async () => {
  const step = spoken("actions:\n  - blind¦\n");
  const [{ snippet }] = await choices(step!);
  assert.equal(
    snippet,
    `- action: cover.set_position
    target:
      entity_id: cover.blind
    data:
      position: $1`,
  );
  assert.equal(step!.slot.start, "actions:\n  ".length);
});

for (const [name, text] of [
  ["a value", "actions:\n  - delay: hall¦"],
  ["a key of a step", "actions:\n  - action: a.b\n    hall¦"],
  ["a template", "actions:\n  - delay: >\n      hall¦"],
  ["data", "actions:\n  - action: a.b\n    data:\n      - hall¦"],
  ["text behind the cursor", "actions:\n  - hall¦ way"],
])
  test("no new step there: " + name, () => {
    assert.equal(spoken(text), undefined);
  });
