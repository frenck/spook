import assert from "node:assert/strict";
import test from "node:test";

import { cardFields } from "../../../src/editor/dashboards/card-fields.ts";
import { cardTypes } from "../../../src/editor/dashboards/card-types.ts";
import { dashboardHover } from "../../../src/editor/hover/dashboard-hover.ts";

test("dashboard, view, section and nested card keys retain exact offsets", () => {
  const text = [
    "title: 👻",
    "views:",
    "  - title: Hall",
    "    path: hall",
    "    sections:",
    "      - type: grid",
    "        cards:",
    "          - type: vertical-stack",
    "            cards:",
    "              - type: conditional",
    "                conditions: []",
    "                card:",
    "                  type: tile",
    "                  'entity': light.hall",
    "                  icon_tap_action:",
    "                    action: perform-action",
    "                    perform_action: light.turn_on",
    "                    data: {entity: test}",
  ].join("\r\n");
  for (const [key, title] of [
    ["views", "Dashboard views"],
    ["path", "View path"],
    ["sections", "View sections"],
    ["cards", "Section cards"],
    ["conditions", "Display conditions"],
    ["'entity'", "Card entity"],
    ["icon_tap_action", "Tap on icon"],
    ["perform_action", "Home Assistant action"],
  ]) {
    const start = text.indexOf(key + ":");
    const result = dashboardHover(text, start + 1);
    assert.ok(result, key);
    assert.equal(result.card.title, title);
    assert.equal(result.start, start);
    assert.equal(result.end, start + key.length);
    assert.match(result.card.docs!, /^\/dashboards\/[\w-]+\/$/);
    assert.equal(dashboardHover(text, result.end), undefined);
  }
  assert.equal(dashboardHover(text, text.indexOf("light.hall")), undefined);
  assert.equal(dashboardHover(text, text.lastIndexOf("entity")), undefined);
});

test("dashboard gestures use the selected action and stay out of custom options", () => {
  const text =
    "views: [{header: {card: {type: button, tap_action: {action: navigate, navigation_path: /home, target: {}}}}}]";
  assert.equal(
    dashboardHover(text, text.indexOf("navigation_path"))?.card.title,
    "Navigation destination",
  );
  assert.equal(dashboardHover(text, text.indexOf("target")), undefined);
  for (const yaml of [
    "views: [{cards: [{type: custom:widget, cards: [{type: tile, entity: x}]}]}]",
    "views: [{cards: [{type: tile, data: {entity: x}}]}]",
    "views: [{cards: [{type: tile, entity: a, entity: b}]}]",
    "views: [{cards: [{type: tile, entity: x}",
    "views: [{cards: [{type: tile, name: 'entity: x'}]}]",
    "views: [{cards: [{type: tile, icon: mdi:lamp}]}] # entity: x",
    "views: [{cards: [{type: button, tap_action: {action: navigate, entity: x}}]}]",
    "views: [{cards: [{type: tile, cards: [{entity: x}]}]}]",
    "views: [{cards: [{type: tile, __proto__: x}]}]",
  ])
    assert.equal(
      dashboardHover(
        yaml,
        yaml.indexOf(yaml.includes("entity") ? "entity" : "__proto__"),
      ),
      undefined,
      yaml,
    );
});

test("explain saved dashboard and view strategy settings only at the strategy key", () => {
  for (const [prefix, key, title] of [
    ["", "strategy", "Dashboard strategy"],
    ["views:\r\n  - title: 👻\r\n    ", "'strategy'", "View strategy"],
  ]) {
    const text =
      prefix + key + ": {type: custom:demo, cards: [{entity: light.test}]}";
    const start = text.indexOf(key);
    const hover = dashboardHover(text, start + 2);
    assert.ok(hover);
    assert.deepEqual([hover.start, hover.end], [start, start + key.length]);
    assert.equal(hover.card.title, title);
    assert.match(hover.card.description!, /stores the strategy settings/);
    assert.match(
      hover.card.description!,
      /Open .* in Home Assistant .*generated/,
    );
    for (const nested of ["type", "cards", "entity"])
      assert.equal(dashboardHover(text, text.indexOf(nested)), undefined);
  }
  for (const text of [
    "views: [{cards: [{type: custom:demo, strategy: {}}]}]",
    "views: [{cards: [{type: button, tap_action: {data: {strategy: {}}}}]}]",
    "strategy: {}\nviews: [{strategy: {}}]",
    "strategy: {}\nstrategy: {}",
  ])
    assert.equal(dashboardHover(text, text.lastIndexOf("strategy")), undefined);
});

test("nested visibility help describes the dashboard condition and exact field", () => {
  const text = `views:
  - sections:
      - visibility:
          - condition: or
            conditions:
              - condition: "screen"
                media_query: "(min-width: 700px)"`;
  for (const word of ["screen", "media_query"]) {
    const hover = dashboardHover(text, text.indexOf(word) + 2);
    assert.ok(hover);
    assert.equal(text.slice(hover.start, hover.end), word);
    assert.match(hover.card.description ?? "", /media query/i);
    assert.equal(hover.card.docs, "/dashboards/conditional/");
  }
  assert.equal(dashboardHover(text, text.indexOf("700px")), undefined);
});

test("visibility values explain location matching and weekdays without interpreting attributes", () => {
  const text = `views:
  - sections:
      - visibility:
          - condition: location
            match_mode: active_zone
          - condition: time
            weekdays: [tue, wed]
          - condition: state
            entity: sensor.hall
            attribute: screen`;
  assert.match(
    dashboardHover(text, text.indexOf("active_zone") + 1)?.card.description ??
      "",
    /current state/,
  );
  assert.equal(
    dashboardHover(text, text.indexOf("wed") + 1)?.card.description,
    "Wednesday",
  );
  assert.equal(dashboardHover(text, text.indexOf("screen") + 1), undefined);
});

test("card values distinguish built-in, custom and unfamiliar types without claiming availability", () => {
  for (const [type, title] of [
    ["tile", "Tile"],
    ["custom:solar-arc-card", "Custom card"],
    ["future-card", "Dashboard card"],
    ["constructor", "Dashboard card"],
  ]) {
    const text = "views: [{cards: [{type: '" + type + "'}]}]";
    const hover = dashboardHover(text, text.indexOf(type) + 1);
    assert.ok(hover);
    assert.equal(hover.card.title, title);
    assert.equal(text.slice(hover.start, hover.end), type);
    if (type === "tile") assert.equal(hover.card.docs, "/dashboards/tile/");
    if (type.startsWith("custom:"))
      assert.match(hover.card.description!, /verify that the card loads/);
  }
});

test("dashboard field hover uses the card's own help in sidebar sections", () => {
  const text =
    "views: [{sidebar: {sections: [{cards: [{type: tile, hide_state: true}]}]}}]";
  const help = dashboardHover(text, text.indexOf("hide_state") + 3);
  assert.ok(help);
  assert.match(help.card.description ?? "", /state/);
  assert.equal(help.card.docs, "/dashboards/tile/");
  assert.equal(
    dashboardHover(
      text.replace("tile", "grid"),
      text.indexOf("hide_state") + 3,
    ),
    undefined,
  );
});

test("shared card keys explain the selected card without losing their titles", () => {
  for (const [type, field, title, phrase, page] of [
    ["thermostat", "entity", "Card entity", "water heater", "thermostat"],
    ["calendar", "entities", "Card entities", "calendar", "calendar"],
    [
      "picture-elements",
      "entity",
      "Card entity",
      "state_image",
      "picture-elements",
    ],
    ["shortcut", "icon", "Display icon", "shortcut", "shortcut"],
    ["humidifier", "features", "Card features", "humidifier", "features"],
    ["picture-glance", "tap_action", "Tap action", "picture", "actions"],
    ["gas-sankey", "collection_key", "collection_key", "energy_", "energy"],
  ]) {
    const text = `views: [{cards: [{type: ${type}, '${field}': x}]}]`;
    const start = text.indexOf("'" + field + "'");
    const result = dashboardHover(text, start + 1);
    assert.ok(result, type);
    assert.equal(result.card.title, title);
    assert.ok(result.card.description?.includes(phrase), type);
    assert.equal(result.card.docs, "/dashboards/" + page + "/");
    assert.equal(text.slice(result.start, result.end), "'" + field + "'");
  }
});

test("every built-in card exposes its own field help in nested layouts", () => {
  for (const type of Object.keys(cardTypes)) {
    const fields = cardFields(type);
    const field =
      Object.keys(fields).find(
        (key) =>
          ![
            "type",
            "visibility",
            "grid_options",
            "view_layout",
            "cards",
            "conditions",
            "card",
            "name",
          ].includes(key),
      ) ?? "view_layout";
    const text = `views: [{cards: [{type: grid, cards: [{type: ${type}, ${field}: x}]}]}]`;
    const hover = dashboardHover(text, text.lastIndexOf(field));
    assert.ok(hover, type);
    assert.equal(hover.card.description, fields[field], type);
  }
});

test("card settings and their values share concise offline suggestions", () => {
  const text = "views: [{cards: [{type: calendar, initial_view: 'listWeek'}]}]";
  for (const word of ["initial_view", "listWeek"]) {
    const hit = dashboardHover(text, text.indexOf(word) + 2)!;
    assert.equal(text.slice(hit.start, hit.end), word);
    assert.match(hit.card.facts![0].value, /dayGridMonth/);
  }
});
