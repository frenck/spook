import assert from "node:assert/strict";
import test from "node:test";

import english from "../../../../l10n/bundle.l10n.json" with { type: "json" };
import { keyPosition } from "../../../../src/editor/dashboards/card-field-position.ts";
import {
  filterFields,
  rowChoices,
  rowFields,
} from "../../../../src/editor/dashboards/entity-rows/fields.ts";
import { rowSlots } from "../../../../src/editor/dashboards/entity-rows/slots.ts";

function keys(text: string) {
  const slot = keyPosition(
    text.replaceAll("¦", ""),
    text.indexOf("¦"),
    rowSlots,
  );
  return slot && Object.keys(slot.fields);
}

const card = (type: string, rest: string) =>
  `views:\n  - cards:\n      - type: ${type}\n        ${rest}`;

test("lists of entity IDs or mappings know the settings of their own card", () => {
  for (const [type, own, other] of [
    ["entities", "secondary_info", "show_last_changed"],
    ["glance", "show_last_changed", "secondary_info"],
    ["picture-glance", "prefix", "name"],
    ["history-graph", "color", "icon"],
    ["statistics-graph", "color", "icon"],
    ["distribution", "color", "icon"],
    ["map", "label_mode", "icon"],
    ["entity-filter", "conditions", "show_last_changed"],
  ]) {
    const names = keys(card(type, "entities:\n          - ¦"));
    assert.equal(names?.[0], "entity", type);
    assert.ok(names.includes(own), type);
    assert.ok(!names.includes(other), type);
  }
  assert.equal(
    keys(card("map", "geo_location_sources:\n          - ¦"))?.[0],
    "source",
  );
  assert.ok(
    keys(card("heading", "badges:\n          - ¦"))?.includes("state_content"),
  );
  assert.ok(keys("views:\n  - badges:\n      - ¦")?.includes("show_name"));
});

test("lists that only take entity IDs have no settings", () => {
  for (const text of [
    card("calendar", "entities:\n          - ¦"),
    card("area", "exclude_entities:\n          - ¦"),
    card("custom:thing", "entities:\n          - ¦"),
    card("badges", "entities:\n          - ¦"),
    card("entities", "entities: [light.hall, na¦]"),
    card("entities", "entities: &shared\n          - ¦"),
  ])
    assert.equal(keys(text), undefined, text);
});

test("a special row replaces the settings of an entity", () => {
  const row = (type: string) =>
    keys(
      card("entities", `entities:\n          - type: ${type}\n            ¦`),
    );

  assert.deepEqual(row("divider"), ["type", "style"]);
  assert.ok(row("input-number-entity")?.includes("secondary_info"));
  assert.equal(row("mystery"), undefined);
  assert.equal(row("custom:thing"), undefined);
  assert.ok(
    keys(
      card(
        "entities",
        "entities:\n          - type: buttons\n            entities:\n              - ¦",
      ),
    )?.includes("show_icon"),
  );
});

test("an entity filter adds its filters to the rows of the card it shows", () => {
  const names = keys(
    card(
      "entity-filter",
      "card:\n          type: glance\n        entities:\n          - ¦",
    ),
  );

  assert.ok(names?.includes("show_last_changed"));
  assert.ok(names?.includes("state_filter"));
});

test("every setting has a translatable description", () => {
  for (const kind of [
    "entities",
    "buttons",
    "glance",
    "picture-glance",
    "history-graph",
    "distribution",
    "map",
    "geo_location_sources",
    "badges",
    "badge-filter",
    "heading",
  ])
    for (const type of [undefined, ...(rowChoices(kind, "type") ?? [])])
      for (const fields of [rowFields, filterFields])
        for (const help of Object.values(fields(kind, type as string)))
          assert.ok(Object.hasOwn(english, help), help);
});
