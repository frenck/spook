import assert from "node:assert/strict";
import test from "node:test";

import {
  energyKeyPosition,
  energyKeyProblems,
} from "../../../src/editor/dashboards/energy-keys.ts";
import { referenceSource } from "../../../src/editor/dashboards/reference-source.ts";

function inspect(yaml: string) {
  return energyKeyPosition(yaml.replace("¦", ""), yaml.indexOf("¦"));
}

test("collection choices share safe keys across views and keep the quoted range", () => {
  const yaml = `views:
  - title: 👻
    cards:
      - type: energy-date-selection
        collection_key: energy_1
      - type: conditional
        card: {type: energy-distribution, collection_key: 'energy_1'}
      - {type: energy-grid-balance, collection_key: "energy_été 2"}
      - type: energy-solar-graph
        collection_key: old
  - sections:
      - cards:
          - type: water-sankey
            "collection_key": "ene¦rgy_here" # keep
          - type: statistics-graph
            energy_date_selection: true
            collection_key: energy_monthly-2
`;
  const start = yaml.indexOf("ene¦");
  assert.deepEqual(inspect(yaml), {
    start,
    end: start + "energy_here".length,
    quote: '"',
    choices: ["energy_1", "energy_été 2", "energy_monthly-2"],
  });
});

test("blank and partial choices preserve spacing, comments and flow delimiters", () => {
  const prefix =
    "views:\r\n  - cards:\r\n      - type: energy-usage-graph\r\n        collection_key:";
  for (const value of ["¦", " ¦ # keep", " '¦'", " ener¦gy"]) {
    const yaml = prefix + value;
    const slot = inspect(yaml);
    assert.ok(slot);
    assert.equal(slot.prefix, value === "¦" ? " " : undefined);
    assert.equal(slot.quote, value.includes("'") ? "'" : "");
    assert.deepEqual(slot.choices, []);
  }
  assert.ok(
    inspect(
      "views: [{cards: [{type: statistics-graph, energy_date_selection: true, collection_key: ¦}]}]",
    ),
  );
  for (const value of [
    " 'energy_¦",
    ' "¦',
    " bad # ¦",
    " energy_¦ elsewhere",
    " !secret energy_¦",
    " &k energy_¦",
  ])
    assert.equal(inspect(prefix + value), undefined, value);
});

test("the frontend checks only the case-sensitive prefix of nonempty keys", () => {
  const text = `views:
  - cards:
      - {type: energy-date-selection, collection_key: Energy_wrong}
      - {type: power-sankey, collection_key: 'year 1'}
      - {type: energy-compare, collection_key: energy_}
      - {type: energy-grid-balance, collection_key: "energy_my collection"}
      - {type: gas-flow-sankey, collection_key: ""}
      - {type: statistics-graph, energy_date_selection: true, collection_key: day}
`;
  const problems = energyKeyProblems(text, referenceSource(text));
  assert.deepEqual(
    problems.map((p) => text.slice(p.start, p.end)),
    ["Energy_wrong", "year 1", "day"],
  );
  for (const problem of problems) {
    assert.equal(problem.code, "dashboard.card.collection");
    assert.match(problem.message, /energy_/);
  }
});

test("skip unrelated, generated and ambiguous collection keys", () => {
  for (const card of [
    "{type: custom:energy-usage-graph, collection_key: old¦}",
    "{type: tile, collection_key: old¦}",
    "{type: statistics-graph, collection_key: old¦}",
    "{type: statistics-graph, energy_date_selection: false, collection_key: old¦}",
    "{type: energy-compare, collection_key: !secret old¦}",
    "{type: energy-compare, collection_key: '{{ old¦ }}'}",
    "{type: energy-compare, collection_key: old¦, collection_key: other}",
    "{type: energy-compare, collection_key: &key old¦}",
    "{type: energy-compare, <<: {}, collection_key: old¦}",
    "{type: custom:wrapper, cards: [{type: energy-compare, collection_key: old¦}]}",
    "&shared {type: energy-compare, collection_key: old¦}",
  ]) {
    const yaml = "views: [{cards: [" + card + "]}]";
    assert.equal(inspect(yaml), undefined, card);
    assert.deepEqual(energyKeyProblems(yaml.replace("¦", "")), [], card);
  }
  const opaque =
    "views: [{strategy: {}, cards: [{type: energy-compare, collection_key: old¦}]}]";
  assert.equal(inspect(opaque), undefined);
  assert.deepEqual(energyKeyProblems(opaque.replace("¦", "")), []);
});
