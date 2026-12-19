import assert from "node:assert/strict";
import test from "node:test";
import { previewCard } from "../../../src/editor/inspection/card-preview.ts";

function at(source: string) {
  const offset = source.indexOf("⌖");
  assert.notEqual(offset, -1);
  return previewCard(source.replace("⌖", ""), offset);
}

test("preview only the enclosing card, including a cursor on its dash", () => {
  const text = `views:
  - title: Private title
    cards:
      - type: entity
        entity: sensor.first
      - type: gauge
        entity: sensor.second
        max: 42
  - title: Other
    cards: []`.replaceAll("\n", "\r\n");
  for (const token of [
    "      - type: gauge",
    "- type: gauge",
    "sensor.second",
    "42",
  ]) {
    assert.deepEqual(at(text.replace(token, "⌖" + token)), {
      type: "gauge",
      entity: "sensor.second",
      max: 42,
    });
  }
  assert.equal(at(text.replace("Other", "⌖Other")), null);
  assert.equal(previewCard(text, -1), null);
  assert.equal(previewCard(text, text.length + 1), null);
});

test("preview the outer layout and strip nested gestures without changing text", () => {
  const text = `views:
  - sections:
      - cards:
          - type: vertical-stack
            cards:
              - type: tile
                entity: light.⌖kitchen
                tap_action: {action: toggle}
                hold_action: {action: url, url_path: https://example.org}
                double_tap_action: {action: more-info}
                icon_tap_action: {action: toggle}`;
  assert.deepEqual(at(text), {
    type: "vertical-stack",
    cards: [{ type: "tile", entity: "light.kitchen" }],
  });
  assert.deepEqual(
    at("views: [{header: {card: {type: entity, entity: light.⌖room}}}]"),
    { type: "entity", entity: "light.room" },
  );
});

test("ignore arbitrary mappings, strategy views, ambiguous YAML and media", () => {
  for (const text of [
    "views: [{badges: [{type: ⌖entity}]}]",
    "views: [{extra: {cards: [{type: ⌖entity}]}}]",
    "views: [{strategy: {}, cards: [{type: ⌖button}]}]",
    "strategy: {}\nviews: [{cards: [{type: ⌖button}]}]",
    "views: [{cards: [{type: ⌖entity, type: tile}]}]",
    "views: [{cards: [{type: ⌖entity}]}",
    "views: [{cards: [{type: ⌖entity, name: !secret name}]}]",
    "views: [{cards: [&a {type: ⌖tile}, *a]}]",
    ...[
      "type: custom:thing",
      "type: entities, entities: [{type: custom:row}]",
      "type: conditional, card: {type: iframe}",
      "type: tile, name: '{{ states() }}'",
      "type: tile, icon: 'https://example.org/secret'",
      "type: entity, image: /local/x",
      "type: button, entity_picture: /other",
      "type: gauge, max: .inf",
      "type: gauge, min: 9999999999999999",
    ].map((fields) => `views: [{cards: [{⌖${fields}}]}]`),
  ])
    assert.equal(at(text), null, text);
});

test("enforce the limit on the UTF-8 bytes of the outgoing card", () => {
  const template = "views: [{cards: [{type: ⌖entity, name: 'NAME'}]}]";
  const bytes = JSON.stringify({ type: "entity", name: "" }).length;
  const name = "é".repeat(Math.floor((65536 - bytes) / 2));
  assert.ok(at(template.replace("NAME", name)));
  assert.equal(at(template.replace("NAME", name + "é")), null);
});
