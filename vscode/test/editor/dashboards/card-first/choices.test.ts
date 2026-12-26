import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "yaml";

import { partChoices } from "../../../../src/editor/dashboards/card-first/choices.ts";
import { partSlot } from "../../../../src/editor/dashboards/card-first/slot.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";

const ids = {
  "light.sofa": "Sofa",
  "light.wall": "Wall",
  "cover.blind": "Blind",
  "light.hidden": "Hidden",
};
const registry = targetRegistry({
  entities: [
    ...Object.keys(ids).map((id) => ({
      id,
      area_id: "living_room",
      hidden: id === "light.hidden",
    })),
    { id: "sensor.attic" },
  ],
  areas: [{ id: "living_room", name: "Living room" }],
  devices: [],
  floors: [],
  labels: [],
});
const data = {
  entities: async () => [
    ...Object.entries(ids).map(([id, name]) => ({ id, name, state: "off" })),
    { id: "sensor.attic", name: "Attic temperature", state: "20", unit: "°C" },
    { id: "climate.studio", name: "Studio", state: "heat" },
  ],
  targets: async () => registry,
} as unknown as HomeData;

const cards = "views:\n  - cards:\n      ";
const sections = "views:\n  - sections:\n      ";

async function choices(before: string, words: string) {
  const text = before + "- " + words;
  const slot = partSlot(text, text.length);
  assert.ok(slot, words);
  return (await partChoices(data, slot)).map((choice) => ({
    ...choice,
    result: parse(text.slice(0, slot.start) + choice.text).views[0],
  }));
}

test("a name gives the cards that suit the entity", async () => {
  const studio = await choices(cards, "studio");
  assert.deepEqual(
    studio.map(({ type }) => type),
    ["thermostat", "tile"],
  );
  assert.deepEqual(studio[0].result.cards, [
    { type: "thermostat", entity: "climate.studio" },
  ]);

  const [gauge] = await choices(cards, "attic gauge");
  assert.deepEqual(gauge.result.cards, [
    { type: "gauge", entity: "sensor.attic" },
  ]);
  const history = await choices(cards, "attic history");
  assert.deepEqual(history[0].result.cards, [
    { type: "history-graph", entities: ["sensor.attic"] },
  ]);
  // A gauge needs a number.
  assert.deepEqual(await choices(cards, "studio gauge"), []);
});

test("a room gives its card, or a tile for everything in it", async () => {
  const room = (await choices(cards, "living room")).filter(
    ({ id }) => id === "living_room",
  );
  assert.deepEqual(
    room.map(({ type, count, domain }) => [type, count, domain]),
    [
      ["area", undefined, undefined],
      ["tile", 3, undefined],
      ["tile", 2, "light"],
      ["tile", 1, "cover"],
    ],
  );
  assert.deepEqual(room[2].result.cards, [
    { type: "tile", entity: "light.sofa" },
    { type: "tile", entity: "light.wall" },
  ]);

  const [lights] = await choices(cards, "living room lights");
  assert.equal(lights.domain, "light");
});

test("a room in a list of sections becomes a section", async () => {
  const [first] = await choices(sections, "living covers");
  assert.deepEqual(first.result.sections, [
    {
      type: "grid",
      cards: [
        { type: "heading", heading: "Living room" },
        { type: "tile", entity: "cover.blind" },
      ],
    },
  ]);
  assert.deepEqual(await choices(sections, "attic"), []);
});

for (const [name, text, kind] of [
  ["a view", "views:\n  - ¦", "view"],
  ["a section", sections + "- ¦", "section"],
  [
    "a sidebar section",
    "views:\n  - sidebar:\n      sections:\n        - ¦",
    "section",
  ],
  ["a card", cards + "- ¦", "card"],
  [
    "a nested card",
    cards + "- type: grid\n        cards:\n          - ¦",
    "card",
  ],
  ["a card in a section", sections + "- cards:\n          - x¦", "card"],
  [
    "an entity",
    cards + "- type: entities\n        entities:\n          - x¦",
    undefined,
  ],
  [
    "a custom card",
    cards + "- type: custom:x\n        cards:\n          - x¦",
    undefined,
  ],
  [
    "text",
    cards + "- type: markdown\n        content: |\n          - x¦",
    undefined,
  ],
  ["a key", cards + "- type:¦", undefined],
] as const)
  test("the list that takes a row: " + name, () => {
    const cursor = text.indexOf("¦");
    assert.equal(partSlot(text.replace("¦", ""), cursor)?.kind, kind);
  });
