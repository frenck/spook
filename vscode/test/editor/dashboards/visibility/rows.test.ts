import assert from "node:assert/strict";
import test from "node:test";

import { isMap, parseDocument } from "yaml";

import { visibilityRows } from "../../../../src/editor/dashboards/visibility/rows.ts";

function names(text: string) {
  const doc = parseDocument(text, { logLevel: "error" });
  assert.deepEqual(doc.errors, []);
  assert.ok(isMap(doc.contents));
  return [...visibilityRows(doc.contents)].map((row) => row.get("name"));
}

test("collect visibility and conditional card rows through nested logical groups", () => {
  const text = `views:
  - badges:
      - type: entity
        visibility: [{name: badge, condition: user}]
    cards:
      - type: conditional
        visibility: [{name: outer, condition: screen}]
        conditions:
          - name: all
            condition: and
            conditions:
              - name: any
                condition: or
                conditions:
                  - name: inverted
                    condition: not
                    conditions: [{name: inner, condition: state}]
              - {name: legacy, entity: light.hall, state: "on"}
        card:
          type: tile
          visibility: [{name: nested, condition: numeric_state}]
`;
  assert.deepEqual(names(text), [
    "badge",
    "outer",
    "all",
    "any",
    "inverted",
    "inner",
    "legacy",
    "nested",
  ]);
});

test("grid and sidebar sections support their own visibility and their cards", () => {
  const text = `views:
  - type: sections
    sections:
      - type: grid
        visibility: [{name: grid}]
        cards:
          - type: tile
            visibility: [{name: tile}]
    sidebar:
      sections:
        - visibility: [{name: sidebar}]
          cards:
            - type: conditional
              conditions: [{name: conditional}]
        - type: custom:grid
          visibility: [{name: custom}]
`;
  assert.deepEqual(names(text).sort(), [
    "conditional",
    "grid",
    "sidebar",
    "tile",
  ]);
});

test("exclude generated layouts, shared containers, tags and unrelated payloads", () => {
  const text = `views:
  - strategy: {}
    sections: [{visibility: [{name: generated}]}]
  - type: custom:view
    cards: [{visibility: [{name: custom}]}]
  - cards: &shared [{visibility: [{name: anchored}]}]
  - cards: *shared
  - cards:
      - type: custom:stack
        cards: [{visibility: [{name: hidden}]}]
      - !include {visibility: [{name: tagged}]}
      - type: tile
        conditions: [{name: unrelated}]
        tap_action:
          data:
            visibility: [{name: payload}]
        visibility:
          - &row {name: anchored}
          - *row
          - {<<: *row, name: merged}
          - !include {name: opaque}
          - {name: tagged, condition: !secret state}
          - {name: valid, condition: state, conditions: [{name: nested}]}
      - type: conditional
        conditions: !include [{name: tagged}]
        visibility: {name: not_a_sequence}
    sidebar: &shared_sidebar
      sections: [{visibility: [{name: anchored}]}]
`;
  assert.deepEqual(names(text), ["valid"]);
  assert.deepEqual(names("strategy: {}\n" + text), []);
});
