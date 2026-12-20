import assert from "node:assert/strict";
import test from "node:test";
import { partEntities } from "../../../src/editor/dashboards/part-entities.ts";

test("part references retain source order, repeated IDs and exact unquoted spans", () => {
  const text = `views:
  - title: 🌘
    badges: ['light.a', {entity: "sensor.room"}]
    header:
      card:
        type: heading
        badges: [{type: entity, entity: light.a}]
    sidebar:
      sections:
        - visibility:
            - condition: or
              conditions:
                - {condition: numeric_state, entity_id: sensor.low, above: input_number.limit}
                - {condition: location, target: {area_id: porch}}
          cards:
            - type: conditional
              conditions: [{entity: switch.day, state: 'on'}]
              card:
                type: area
                area: "café"
                visibility: [{condition: state, entity: sun.sun}]
                tap_action:
                  action: perform-action
                  perform_action: light.turn_on
                  target:
                    entity_id: [light.a, light.b]
                    exclude: {device_id: 'abcdef'}
                    floor_id: upper
                    label_id: night
                hold_action: {action: more-info, entity: light.b}
                double_tap_action: {action: call-service, service: light.turn_on, service_data: {entity_id: light.c}}
`.replaceAll("\n", "\r\n");
  const refs = partEntities(text);
  for (const { start, end, value } of refs)
    assert.equal(text.slice(start, end), value);
  assert.deepEqual(
    refs.map(({ kind, value }) => kind + " " + value),
    [
      "entity light.a",
      "entity sensor.room",
      "entity light.a",
      "entity sensor.low",
      "entity input_number.limit",
      "area porch",
      "entity switch.day",
      "area café",
      "entity sun.sun",
      "entity light.a",
      "entity light.b",
      "device abcdef",
      "floor upper",
      "label night",
      "entity light.b",
      "entity light.c",
    ],
  );
});

test("exclude custom and generated descendants, tagged or encoded IDs and arbitrary payloads", () => {
  const text = `views:
  - strategy: {}
    badges: [sensor.hidden]
  - type: custom:view
    cards: [{entity: light.custom}]
  - cards:
      - type: custom:stack
        cards: [{entity: light.custom}]
      - !include {type: tile, entity: light.tagged}
      - type: entities
        entities: [!secret light.secret, 'light.ok', "light.\\u0061", '{{ dynamic }}', {entity: switch.keep}]
        visibility: [{condition: user, entity: light.user}]
        hold_action: {action: !secret more-info, entity: light.private}
        tap_action:
          action: perform-action
          perform_action: notify.send_message
          data:
            message: sensor.payload
            options: {entity_id: sensor.nested}
            device_id: private
      - type: markdown
        visibility: [{condition: !secret state, entity: light.hidden}]
        content: "entity: light.fake"
        settings: {area_id: ignored}
        hold_action: {action: navigate, target: {area_id: skipped}}
`;
  assert.deepEqual(
    partEntities(text).map((row) => row.value),
    ["light.ok", "switch.keep"],
  );
  assert.deepEqual(partEntities("strategy: {}\n" + text), []);
  assert.deepEqual(partEntities("views: ["), []);
});

test("grid visibility references follow logical lists and skip malformed or opaque conditions", () => {
  const text = `views:
  - sections:
      - type: grid
        visibility:
          - condition: and
            conditions:
              - condition: not
                conditions: [{entity: light.ok, state: "off"}]
              - condition: or
                conditions: {entity: light.not_a_list, state: "on"}
      - type: other
        visibility: [{condition: state, entity: light.other}]
    cards:
      - type: conditional
        conditions: {condition: state, entity: light.unlisted}
        visibility: &shared [{condition: state, entity: light.anchored}]
`;
  assert.deepEqual(
    partEntities(text).map((row) => row.value),
    ["light.ok"],
  );
});
