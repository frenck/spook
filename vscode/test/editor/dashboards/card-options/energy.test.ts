import assert from "node:assert/strict";
import test from "node:test";

import {
  energyLists,
  energyOptions,
} from "../../../../src/editor/dashboards/card-options/energy.ts";
import { energyFields } from "../../../../src/editor/dashboards/energy-fields.ts";

test("energy options only cover documented card fields and separate list items", () => {
  for (const [type, fields] of Object.entries(energyFields)) {
    const scalar = energyOptions[type] ?? {};
    const list = energyLists[type] ?? {};
    assert.deepEqual(
      Object.keys({ ...scalar, ...list }).sort(),
      Object.keys(fields)
        .filter(
          (key) => !["title", "collection_key", "max_devices"].includes(key),
        )
        .sort(),
      type,
    );
    for (const field of Object.keys(list))
      assert.equal(scalar[field], undefined);
  }
  assert.deepEqual(energyLists["energy-devices-graph"].modes, ["bar", "pie"]);
  assert.deepEqual(energyLists["energy-sources-table"].types, [
    "grid",
    "solar",
    "battery",
    "home",
    "gas",
    "water",
  ]);
});

test("date picker directions, Sankey layouts and native boolean choices stay distinct", () => {
  const picker = energyOptions["energy-date-selection"];
  assert.deepEqual(picker.vertical_opening_direction, ["auto", "up", "down"]);
  assert.deepEqual(picker.opening_direction, [
    "auto",
    "right",
    "left",
    "center",
  ]);
  for (const [type, fields] of Object.entries(energyOptions)) {
    if (type.endsWith("-sankey"))
      assert.deepEqual(fields.layout, ["auto", "vertical", "horizontal"]);
    for (const [key, values] of Object.entries(fields))
      if (key !== "layout" && !key.endsWith("opening_direction"))
        assert.deepEqual(values, [true, false], type + "." + key);
  }
});
