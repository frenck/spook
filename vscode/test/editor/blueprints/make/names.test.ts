import assert from "node:assert/strict";
import test from "node:test";

import { detailsOf } from "../../../../src/editor/blueprints/make/details.ts";
import { idOf } from "../../../../src/editor/blueprints/make/inputs.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { initializeTranslations } from "../../../../src/i18n.ts";
import { useDutch } from "../../../dutch.ts";
import { emptyHome, make } from "./making.ts";

const hall = `triggers:
  - trigger: state
    entity_id: binary_sensor.hall
    to: "on"
  - trigger: numeric_state
    entity_id: sensor.hall
    below: 18
  - trigger: time
    at: "18:00"
conditions:
  - condition: time
    after: "18:00:00"
    before: "23:00:00"
actions:
  - action: light.turn_on
    target:
      entity_id: [light.hall, light.stairs]
      area_id: kitchen
  - delay: "00:05:00"
  - action: climate.set_temperature
    data:
      target_temp_high: 21
      api_key: abc123
`;

const words: Record<string, string> = {
  "light._": "Lamp",
  "binary_sensor.motion": "Beweging",
  "sensor.temperature": "Temperatuur",
};

const deviceClasses: Record<string, string> = {
  "binary_sensor.hall": "motion",
  "sensor.hall": "temperature",
};

const home = {
  ...emptyHome,
  deviceClass: (id: string) => deviceClasses[id],
  entityKind: (domain: string, deviceClass = "_") =>
    words[`${domain}.${deviceClass}`],
};

const namesOf = (text: string, details = home) =>
  make(text, { home: details }).inputs.map(({ id, name }) => [id, name]);

test("an input has a name in the language of the user, and an ID to match", (context) => {
  useDutch(context);
  const names = namesOf(hall);
  assert.deepEqual(new Set(names.map(([id]) => id)).size, names.length);
  for (const expected of [
    ["beweging_sensor", "Beweging (sensor)"],
    ["temperatuur_sensor", "Temperatuur (sensor)"],
    ["temperatuur_onder", "Temperatuur (onder)"],
    ["tijd", "Tijd"],
    ["starttijd", "Starttijd"],
    ["eindtijd", "Eindtijd"],
    ["lamp", "Lamp"],
    ["lamp_2", "Lamp 2"],
    ["ruimte", "Ruimte"],
    ["vertraging", "Vertraging"],
    ["hoogste_temperatuur", "Hoogste temperatuur"],
    // The name of the setting, in every language.
    ["api_key", "Api key"],
  ])
    assert.deepEqual(
      names.find(([id]) => id === expected[0]),
      expected,
    );
});

test("in English a name is what its ID says", () => {
  const names = namesOf(hall);
  assert.ok(names.some(([id, name]) => id === "light_2" && name === "Light 2"));
  assert.ok(names.some(([, name]) => name === "Motion sensor"));
});

test("without a word from Home Assistant, an entity keeps its English name", (context) => {
  useDutch(context);
  const names = namesOf(hall, emptyHome as typeof home);
  assert.deepEqual(
    names.filter(([id]) => id.startsWith("light")),
    [
      ["light", "Light"],
      ["light_2", "Light 2"],
    ],
  );
});

test("a translated name does not take the place of a variable", (context) => {
  useDutch(context);
  const text = `variables: {lamp: 1}
actions:
  - action: light.turn_on
    target: {entity_id: light.hall}
`;
  assert.deepEqual(namesOf(text), [["lamp_2", "Lamp 2"]]);
});

test("a name without a letter that fits in an ID gets the English one", (context) => {
  initializeTranslations("ja", { t: (key: string) => key } as Parameters<
    typeof initializeTranslations
  >[1]);
  context.after(() =>
    initializeTranslations("en", { t: (key: string) => key } as Parameters<
      typeof initializeTranslations
    >[1]),
  );
  const text = `actions:
  - action: light.turn_on
    target: {entity_id: [light.hall, light.stairs]}
`;
  assert.deepEqual(namesOf(text, { ...home, entityKind: () => "照明" }), [
    ["light", "照明"],
    ["light_2", "照明 2"],
  ]);
});

test("a German sharp s stays readable in an ID", () => {
  assert.equal(idOf("Außentemperatur"), "aussentemperatur");
});

test("Home Assistant says what its entities are called", async () => {
  const details = await detailsOf({
    inventory: async () => ({ registry: {}, states: new Map() }),
    entityKinds: async () => ({
      "component.light.entity_component._.name": "Lamp",
      "component.sensor.entity_component.temperature.name": "Temperatuur",
    }),
  } as unknown as HomeData);
  assert.equal(details?.entityKind("light"), "Lamp");
  assert.equal(details?.entityKind("sensor", "temperature"), "Temperatuur");
  assert.equal(details?.entityKind("fan"), undefined);
});
