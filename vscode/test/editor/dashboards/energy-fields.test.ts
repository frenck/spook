import assert from "node:assert/strict";
import test from "node:test";

import { cardTypes } from "../../../src/editor/dashboards/card-types.ts";
import { energyFields } from "../../../src/editor/dashboards/energy-fields.ts";

test("every energy card supports a collection key and leaves layout to the caller", () => {
  const ids = Object.keys(cardTypes).filter(
    (id) => cardTypes[id].docs === "/dashboards/energy/",
  );
  assert.deepEqual(Object.keys(energyFields).sort(), ids.sort());
  for (const fields of Object.values(energyFields)) {
    assert.match(fields.collection_key, /energy_/);
    for (const key of ["type", "visibility", "grid_options", "view_layout"]) {
      assert.equal(fields[key], undefined);
    }
  }
});

test("energy cards offer options specific to their rendering and controls", () => {
  assert.match(
    energyFields["energy-date-selection"].opening_direction,
    /center/,
  );
  assert.deepEqual(Object.keys(energyFields["energy-compare"]), [
    "collection_key",
  ]);
  assert.ok(energyFields["energy-distribution"].link_dashboard);
  assert.ok(energyFields["energy-sources-table"].show_only_totals);
  assert.ok(energyFields["power-sources-graph"].show_legend);
  assert.equal(energyFields["energy-solar-graph"].show_legend, undefined);
  assert.ok(energyFields["energy-grid-balance"].title);
  assert.equal(energyFields["energy-grid-neutrality-gauge"].title, undefined);
  assert.match(energyFields["energy-devices-graph"].modes, /pie/);
  assert.equal(energyFields["energy-devices-detail-graph"].modes, undefined);
  for (const id of [
    "energy",
    "power",
    "water",
    "water-flow",
    "gas",
    "gas-flow",
  ]) {
    const fields = energyFields[id + "-sankey"];
    assert.ok(
      fields.show_values && fields.group_by_floor && fields.group_by_area,
    );
    assert.match(fields.max_devices, /Other/);
  }
});
