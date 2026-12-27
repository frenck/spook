import assert from "node:assert/strict";
import test from "node:test";

import {
  dashboardParts,
  focusRanges,
  partAt,
} from "../../../src/editor/dashboards/dashboard-parts.ts";

const yaml = `title: Draft
views:
  - title: Home
    badges:
      - sensor.outdoor
    sections:
      - type: grid
        cards:
          - type: vertical-stack
            cards:
              - type: entities
                title: Lights
                entities:
                  - light.hall
          - type: tile
            entity: light.hall
  - title: Home
    cards: [{type: tile, entity: light.hall}]`.replaceAll("\n", "\r\n");

test("preserve repeated views, scalar badges and nested cards with their breadcrumbs", () => {
  const parts = dashboardParts(yaml);
  assert.deepEqual(
    parts.map((p) => p.name),
    [
      "Home",
      "sensor.outdoor",
      "Section 1",
      "vertical-stack",
      "Lights",
      "light.hall",
      "Home",
      "light.hall",
    ],
  );
  assert.equal(parts[4].breadcrumb, "Home › Section 1 › vertical-stack");
  assert.equal(parts[4].anchor, yaml.indexOf("Lights"));
  assert.equal(parts.at(-1)?.anchor, yaml.lastIndexOf("light.hall"));
  assert.equal(parts[1].kind, "badge");
});

test("focus the innermost dashboard part including list markers, indentation and entity rows", () => {
  const parts = dashboardParts(yaml);
  const at = (text: string) => partAt(parts, yaml, yaml.indexOf(text));
  assert.equal(at("title: Draft"), undefined);
  assert.equal(at("- title: Home"), parts[0]);
  assert.equal(at("- sensor.outdoor"), parts[1]);
  assert.equal(at("      - type: grid"), parts[2]);
  assert.equal(at("- light.hall"), parts[4]);
  assert.equal(at("- type: tile"), parts[5]);
  assert.equal(partAt(parts, yaml, yaml.lastIndexOf("light.hall")), parts[7]);
});

test("only fold disjoint native ranges, including when a single-line badge has no range", () => {
  const ranges = [
    { start: 1, end: 20 },
    { start: 2, end: 6 },
    { start: 3, end: 6 },
    { start: 7, end: 14 },
    { start: 9, end: 11 },
  ];
  assert.deepEqual(focusRanges(ranges, 6, 6), {
    fold: [7, 9],
    unfold: [1, 2, 3],
  });
  assert.deepEqual(focusRanges(ranges, 7, 14), {
    fold: [2, 3],
    unfold: [1, 7, 9],
  });
  assert.deepEqual(focusRanges([], 0, 0), { fold: [], unfold: [] });
});

test("skip arbitrary custom options and aliases instead of inventing navigation targets", () => {
  const items = dashboardParts(
    "views:\n  - cards:\n      - &first\n        type: custom:widget\n        options: {cards: [{type: tile}]}\n      - *first\n",
  );
  assert.deepEqual(
    items.map((i) => i.kind),
    ["view", "card"],
  );
});

test("view paths distinguish repeated card titles even after an included view", () => {
  const parts = dashboardParts(`views:
  - !include outside.yaml
  - title: Lights
    path: indoor
    cards: [{type: tile, name: Lamp}]
  - title: Lights
    path: outdoor
    cards: [{type: tile, name: Lamp}]
`);
  assert.deepEqual(
    parts.filter((part) => part.kind === "view").map((part) => part.detail),
    ["View · /indoor", "View · /outdoor"],
  );
  assert.deepEqual(
    parts.filter((part) => part.name === "Lamp").map((part) => part.breadcrumb),
    ["Lights · /indoor", "Lights · /outdoor"],
  );
});

test("sidebar cards retain the sidebar breadcrumb and focus range", () => {
  const text = `views:
  - title: Home
    sidebar:
      sections:
        - type: grid
          cards:
            - type: tile
              entity: light.study`;
  const parts = dashboardParts(text);
  const card = partAt(parts, text, text.indexOf("light.study"));
  assert.equal(card?.breadcrumb, "Home › Sidebar › Section 1");
  assert.equal(card?.name, "light.study");
});

test("nested sidebar entries share names, entities and gestures only with their ancestors", () => {
  const text = `views:
  - title: Downstairs
    badges: [sensor.temperature]
    sidebar:
      sections:
        - type: grid
          cards:
            - type: vertical-stack
              cards:
                - type: entities
                  title: Desk
                  entities:
                    - light.office
                    - entity: light.desk
                      name: Reading lamp
                      tap_action:
                        action: perform-action
                        perform_action: light.turn_on
                        target: {entity_id: [light.desk, light.wall]}
                      hold_action:
                        action: navigate
                        navigation_path: /my-home/café?private=1
                - type: button
                  name: Next
                  icon_double_tap_action:
                    action: call-service
                    service: script.next
  - title: Other
    subview: true
    back_path: /my-home/main#private
    cards: [{type: area, navigation_path: /my-home/map}]`.replaceAll(
    "\n",
    "\r\n",
  );
  const parts = dashboardParts(text);
  function words(name: string) {
    return parts.find((part) => part.name === name)?.search?.split(" · ") ?? [];
  }
  for (const name of [
    "Downstairs",
    "Sidebar › Section 1",
    "vertical-stack",
    "Desk",
  ]) {
    const terms = words(name);
    for (const term of [
      "Reading lamp",
      "light.office",
      "light.desk",
      "light.wall",
      "light.turn_on",
      "/my-home/café",
    ])
      assert.ok(terms.includes(term), name + " should include " + term);
    assert.equal(terms.filter((word) => word === "light.desk").length, 1);
  }
  assert.ok(words("Downstairs").includes("sensor.temperature"));
  assert.ok(words("vertical-stack").includes("Desk"));
  assert.ok(words("Next").includes("script.next"));
  assert.ok(!words("Desk").includes("script.next"));
  assert.ok(!words("Next").includes("light.desk"));
  assert.deepEqual(words("Other"), ["/my-home/main", "/my-home/map"]);
  assert.ok(parts.every((part) => !part.search?.includes("private")));
});

test("omit arbitrary payloads, tagged values and custom options from search", () => {
  const parts = dashboardParts(`views:
  - title: Home
    cards:
      - type: button
        name: Button
        entity: !secret light.private
        hold_action:
          action: perform-action
          perform_action: script.run
          data:
            message: private
            nested: {entity: light.private}
        tap_action:
          action: navigate
          navigation_path: https://private.example/
      - type: custom:widget
        options: {entity: light.private}
      - type: markdown
        content: private`);
  assert.ok(parts[0].search?.includes("script.run"));
  assert.ok(parts.every((part) => !part.search?.includes("private")));
});

test("skip generated views and focus a custom card as a single unit", () => {
  const text = `views:
  - strategy: {type: demo}
    cards: [{type: tile, entity: light.generated}]
  - title: Home
    cards:
      - type: custom:wrapper
        name: Weather
        cards: [{type: tile, entity: light.internal}]`;
  const parts = dashboardParts(text);
  assert.deepEqual(
    parts.map(({ name }) => name),
    ["Home", "Weather"],
  );
  assert.equal(partAt(parts, text, text.indexOf("light.generated")), undefined);
  assert.equal(partAt(parts, text, text.indexOf("light.internal")), parts[1]);
  assert.ok(parts.every((part) => !part.search));
  assert.deepEqual(dashboardParts("strategy: {type: demo}\n" + text), []);
});

test("custom card options and tagged labels stay out of picker names and search", () => {
  const parts = dashboardParts(`views:
  - title: Home
    cards:
      - type: custom:widget
        name: !secret private_name
        entity: light.private
        tap_action: {action: navigate, navigation_path: /private}
        cards: [{type: tile, entity: light.private}]
      - type: tile
        entity: !secret private_entity`);
  assert.deepEqual(
    parts.map(({ name }) => name),
    ["Home", "custom:widget", "tile"],
  );
  assert.ok(parts.every((part) => !part.search));
});

test("custom and indirect card options do not contribute search terms to ancestor parts", () => {
  const parts = dashboardParts(`widget: &widget custom:wrapper
views:
  - title: Home
    cards:
      - type: vertical-stack
        cards:
          - type: *widget
            name: Weather
            cards: [{type: tile, entity: light.private}]
            tap_action: {action: navigate, navigation_path: /private}
          - type: " custom:wrapper"
            entities: [sensor.private]
            badges: [light.private]
          - type: tile
            entity: light.visible`);
  assert.ok(parts.some((part) => part.name === "Weather"));
  assert.equal(parts[0].search, "light.visible");
  assert.doesNotMatch(JSON.stringify(parts), /private/);
});
