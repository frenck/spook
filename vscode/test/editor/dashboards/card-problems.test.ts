import assert from "node:assert/strict";
import test from "node:test";
import { cardProblems } from "../../../src/editor/dashboards/card-problems.ts";
import { cardFields } from "../../../src/editor/dashboards/card-fields.ts";
import { requiredFields } from "../../../src/editor/dashboards/card-problems.ts";

const card = (content: string) =>
  "views: [{title: 👻, cards: [{" + content + "}]}]";
test("card requirements match the fields offered to authors", () => {
  for (const type of [
    "tile",
    "entity",
    "entities",
    "area",
    "markdown",
    "iframe",
    "picture",
    "grid",
    "horizontal-stack",
    "vertical-stack",
    "conditional",
    "gauge",
    "sensor",
    "light",
    "alarm-panel",
    "media-control",
    "thermostat",
    "weather-forecast",
    "history-graph",
    "statistics-graph",
  ]) {
    const [issue] = cardProblems(card("type: " + type));
    assert.equal(issue?.code, "dashboard.card.required", type);
    assert.equal(card("type: " + type).slice(issue.start, issue.end), type);
    for (const key of requiredFields(type, [])) {
      assert.ok(cardFields(type)[key], type + "." + key);
      assert.ok(issue.message.includes("“" + key + "”"), issue.message);
    }
  }
});
test("support alternatives, explicit lists and opaque payloads without false warnings", () => {
  for (const payload of [
    "type: tile, entity: light.hall, future_option: false",
    "type: button",
    "type: heading",
    "type: picture, image_entity: person.ada",
    "type: picture, image: /local/hall.png",
    "type: weather-forecast, entity: weather.home",
    "type: conditional, conditions: [], card: {type: button}",
    "type: grid, cards: []",
    "type: entities, entities: !include entities.yaml",
    "type: custom:widget, hide_stat: true, cards: [{type: tile}]",
    "type: future-card, entit: light.outside",
    "type: tile, entity: light.hall, hide_stat: true, hide_state: false",
    "type: tile, <<: {entity: light.test}",
    "type: !secret card",
    "type: tile, strategy: {}",
  ])
    assert.deepEqual(cardProblems(card(payload)), [], payload);
});
test("card fields are checked in nested layout slots and fixes touch only the key", () => {
  const text = `views:
  - title: 🌙
    sidebar:
      sections:
        - cards:
            - type: vertical-stack
              cards:
                - type: tile
                  'entit': light.hall # keep
                  hide_stat: false
                - type: conditional
                  conditions: {}
                  card: []
                - type: statistics-graph
                  entities: []`;
  const found = cardProblems(text);
  assert.deepEqual(
    found.map((p) => [text.slice(p.start, p.end), p.code, p.replacement]),
    [
      ["entit", "dashboard.card.field", "entity"],
      ["hide_stat", "dashboard.card.field", "hide_state"],
      ["conditions", "dashboard.card.shape", undefined],
      ["card", "dashboard.card.shape", undefined],
      ["[]", "dashboard.card.required", undefined],
    ],
  );
});
