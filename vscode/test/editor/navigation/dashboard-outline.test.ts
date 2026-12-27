import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import { dashboardOutline } from "../../../src/editor/navigation/dashboard-outline.ts";

function outline(text: string) {
  const root = parseDocument(text).contents;
  assert.ok(isMap(root));
  return dashboardOutline(root);
}

test("dashboard navigation follows views, badges, sections and cards in source order", () => {
  const text = `title: Ignored
views:
  - title: "🏡 Home"
    header:
      card: {type: markdown, content: Welcome}
    badges:
      - sensor.weather
      - type: entity
        entity: person.alex
        name: Alex
    sections:
      - type: grid
        cards:
          - type: heading
            heading: Kitchen
          - type: tile
            entity: light.kitchen
  - subview: true
    path: details
`.replaceAll("\n", "\r\n");
  const [home, details] = outline(text);
  assert.equal(home.name, "🏡 Home");
  assert.equal(text.slice(home.selectionStart, home.selectionEnd), '"🏡 Home"');
  assert.equal(details.name, "details");
  assert.equal(details.detail, "Subview");
  assert.deepEqual(
    home.children.map(({ name, kind }) => [name, kind]),
    [
      ["markdown", "card"],
      ["sensor.weather", "badge"],
      ["Alex", "badge"],
      ["Section 1", "section"],
    ],
  );
  const [heading, light] = home.children[3].children;
  assert.equal(heading.name, "Kitchen");
  assert.equal(light.name, "light.kitchen");
  assert.ok(text.slice(light.start, light.end).includes("type: tile"));
  assert.equal(
    text.slice(light.selectionStart, light.selectionEnd),
    "light.kitchen",
  );
});

test("stacked and conditional cards preserve repeated entity locations", () => {
  const [view] = outline(`views:
  - cards:
      - type: vertical-stack
        cards:
          - type: conditional
            conditions: [{entity: sensor.hidden}]
            card:
              type: entities
              title: Lights
              entities:
                - light.desk
                - entity: light.desk
                  name: Reading
`);
  assert.equal(view.name, "View 1");
  const list = view.children[0].children[0].children[0];
  assert.equal(list.name, "Lights");
  assert.deepEqual(
    list.children.map((row) => row.name),
    ["light.desk", "Reading"],
  );
  assert.ok(list.children[0].end <= list.children[1].start);
});

test("untitled containers select their first key", () => {
  const text = "views: [{sections: [{cards: []}]}]";
  const [view] = outline(text);
  const [section] = view.children;
  assert.equal(text.slice(view.selectionStart, view.selectionEnd), "sections");
  assert.equal(
    text.slice(section.selectionStart, section.selectionEnd),
    "cards",
  );
});

test("ignore arbitrary custom options, malformed entries and aliases", () => {
  const [view] = outline(`views:
  - cards:
      - &original
        type: custom:weather
        cards: [{type: tile}]
        card: {type: entities}
        badges: [sensor.fake]
        entities: [sensor.fake]
        options:
          cards: [{type: tile}]
          entities: [sensor.fake]
      - *original
      -
    badges: {}
  - invalid
`);
  assert.deepEqual(
    view.children.map((card) => card.name),
    ["custom:weather"],
  );
  assert.deepEqual(view.children[0].children, []);
  assert.deepEqual(
    outline("strategy: {type: original-states}\nviews: [{title: Hidden}]"),
    [],
  );
});

test("sidebar grids retain source order and distinguish repeated section names", () => {
  const text = `views:
  - type: sections
    sections:
      - title: Lights
        cards: []
    sidebar:
      sections:
        - type: grid
          title: Lights
          cards: [{type: tile, entity: light.hall}]
        - cards: [{type: markdown}]
    badges: [sensor.outside]`;
  const [view] = outline(text);
  assert.deepEqual(
    view.children.map(({ name }) => name),
    ["Lights", "Sidebar › Lights", "Sidebar › Section 2", "sensor.outside"],
  );
  const [card] = view.children[1].children;
  assert.equal(card.kind, "card");
  assert.equal(
    text.slice(card.selectionStart, card.selectionEnd),
    "light.hall",
  );
});

test("ignore sidebar-shaped custom options and non-grid or generated sections", () => {
  const views = outline(`views:
  - type: custom:other
    sidebar: {sections: [{cards: [{type: tile}]}]}
  - panel: true
    sidebar: {sections: [{cards: [{type: tile}]}]}
  - strategy: {type: demo}
    sidebar: {sections: [{cards: [{type: tile}]}]}
  - sections: []
    sidebar:
      sections:
        - type: custom:other
          cards: [{type: tile}]
        - strategy: {type: demo}
          cards: [{type: tile}]`);
  assert.deepEqual(
    views.map((view) => view.name),
    ["View 1", "View 2", "View 4"],
  );
  for (const view of views) assert.deepEqual(view.children, []);
});

test("custom header and sidebar options cannot supply outline children", () => {
  const [view] = outline(`views:
  - type: sections
    header:
      type: custom:header
      card: {type: tile, entity: light.hidden}
    sidebar:
      type: custom:sidebar
      sections: [{cards: [{type: tile, entity: light.hidden}]}]
    sections:
      - cards: [{type: custom:wrapper, name: Visible}]`);
  assert.deepEqual(
    view.children.map((item) => item.name),
    ["Section 1"],
  );
  assert.equal(view.children[0].children[0].name, "Visible");
});

test("do not descend into cards whose type or strategy is indirect", () => {
  const [view] = outline(`widget: &widget custom:wrapper
generated: &generated {strategy: {type: demo}}
views:
  - cards:
      - type: *widget
        name: Weather
        cards: [{type: tile, entity: light.hidden}]
      - <<: *generated
        entity: light.hidden
        card: {type: entities}
      - type: tile
        entity: light.visible
`);
  assert.deepEqual(
    view.children.map((card) => card.name),
    ["Weather", "Card 2", "light.visible"],
  );
  assert.ok(view.children.every((card) => !card.children.length));
});

test("a merged root can hide a dashboard strategy", () => {
  assert.deepEqual(
    outline("<<: {strategy: {type: demo}}\nviews: [{title: Hidden}]"),
    [],
  );
});
