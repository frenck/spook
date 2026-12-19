import assert from "node:assert/strict";
import test from "node:test";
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
