import assert from "node:assert/strict";
import test from "node:test";

import { cardFields } from "../../../src/editor/dashboards/card-fields.ts";
import { cardProblems } from "../../../src/editor/dashboards/card-problems.ts";
import { requiredFields } from "../../../src/editor/dashboards/card-requirements.ts";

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
    "calendar",
    "entity-filter",
    "glance",
    "humidifier",
    "logbook",
    "map",
    "picture-elements",
    "picture-entity",
    "picture-glance",
    "plant-status",
    "statistic",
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

test("filter cards accept per-row filters and supply entities only to their immediate child", () => {
  for (const payload of [
    "entities: [sensor.a], conditions: [], card: {type: glance}",
    "entities: [{entity: light.a, state_filter: ['on']}], card: {type: entities}",
    "entities: [{entity: light.a, conditions: []}], state_filter: ['on']",
    "entities: [!include row.yaml]",
    "entities: !include entities.yaml",
    "entities: [light.a], conditions: '{{ conditions }}'",
  ])
    assert.deepEqual(
      cardProblems(card("type: entity-filter, " + payload)),
      [],
      payload,
    );
  const [missing] = cardProblems(
    card("type: entity-filter, entities: [sensor.a]"),
  );
  assert.match(missing.message, /“conditions” or “state_filter”/);
  const [nested] = cardProblems(
    card(
      "type: entity-filter, entities: [sensor.a], conditions: [], card: {type: grid, cards: [{type: glance}]}",
    ),
  );
  assert.match(nested.message, /Glance.*entities/);
});

test("incompatible filters are flagged at their own level only", () => {
  const text = card(
    "type: entity-filter, conditions: [], 'state_filter': [], entities: [{entity: light.a, state_filter: [], conditions: []}, {entity: light.b, conditions: !include filters.yaml, state_filter: []}]",
  );
  const issues = cardProblems(text);
  assert.deepEqual(
    issues.map((issue) => [issue.code, text.slice(issue.start, issue.end)]),
    Array(2).fill(["dashboard.card.conflict", "state_filter"]),
  );
  assert.ok(issues[0].start < issues[1].start);
});

test("activity accepts legacy entities and ranks target for new configurations", () => {
  assert.deepEqual(requiredFields("logbook", []), ["target"]);
  assert.deepEqual(requiredFields("logbook", ["entities"]), []);
  for (const value of [
    "entities: [light.a]",
    "target: {floor_id: first}",
    "entities: !include entities.yaml",
    "entities: '{{ lights }}'",
  ])
    assert.deepEqual(cardProblems(card("type: logbook, " + value)), []);
  for (const value of ["entities: []", "target: {}"])
    assert.equal(
      cardProblems(card("type: logbook, " + value))[0]?.code,
      "dashboard.card.required",
    );
  assert.equal(
    cardProblems(card("type: logbook, entities: light.a"))[0]?.code,
    "dashboard.card.shape",
  );
});

test("map sources support automatic and explicit selection", () => {
  for (const payload of [
    "show_all: true",
    "entities: [person.home]",
    "geo_location_sources: [all], entities: []",
    "show_all: false, entities: [person.home]",
    "show_all: !secret show, entities: [person.home]",
  ])
    assert.deepEqual(cardProblems(card("type: map, " + payload)), [], payload);
  for (const payload of ["show_all: false", "entities: []"])
    assert.equal(
      cardProblems(card("type: map, " + payload))[0]?.code,
      "dashboard.card.required",
    );
  for (const payload of [
    "geo_location_sources: [all]",
    "entities: [person.home]",
  ])
    assert.equal(
      cardProblems(card("type: map, show_all: true, " + payload))[0]?.code,
      "dashboard.card.conflict",
    );
});

test("picture sources honor implicit domains, alternate images and dynamic values", () => {
  for (const payload of [
    "picture-entity, entity: camera.front",
    "picture-entity, entity: image.front",
    "picture-entity, entity: person.home",
    "picture-entity, entity: light.hall, show_entity_picture: true",
    "picture-entity, entity: '{{ person }}'",
    "picture-entity, entity: !secret camera",
    "picture-glance, entities: [], camera_image: camera.front",
    "picture-elements, elements: [], image_entity: image.test",
    "picture-elements, elements: [], state_image: !include image.yaml",
    "picture-elements, elements: [], state_image: {}, entity: switch.test",
  ])
    assert.deepEqual(cardProblems(card("type: " + payload)), [], payload);
  assert.match(
    cardProblems(
      card(
        "type: picture-entity, entity: light.hall, show_entity_picture: false",
      ),
    )[0].message,
    /show_entity_picture/,
  );
  assert.match(
    cardProblems(
      card(
        "type: picture-glance, entities: [], state_image: {}, image: /local/x.jpg",
      ),
    )[0].message,
    /“entity”/,
  );
  assert.deepEqual(
    requiredFields("picture-elements", ["state_image", "elements"]),
    ["entity"],
  );
});
