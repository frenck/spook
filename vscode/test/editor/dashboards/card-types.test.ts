import assert from "node:assert/strict";
import test from "node:test";

import { cardTypes } from "../../../src/editor/dashboards/card-types.ts";

test("card titles and links follow the dashboard names where they differ from YAML", () => {
  assert.equal(cardTypes.logbook.title, "Activity");
  assert.equal(cardTypes.iframe.title, "Webpage");
  assert.equal(cardTypes.iframe.docs, "/dashboards/iframe/");
  assert.equal(cardTypes.tile.docs, "/dashboards/tile/");
  assert.equal(cardTypes["energy-compare"].docs, "/dashboards/energy/");
  assert.equal(cardTypes["timer-list"].docs, undefined);
  assert.match(cardTypes["shopping-list"].description, /legacy/);
});

test("card metadata includes picker cards and excludes badge, row and internal types", () => {
  const values = Object.values(cardTypes);
  assert.equal(values.length, 63);
  assert.equal(
    values.filter((item) => item.docs === "/dashboards/energy/").length,
    22,
  );
  for (const { title, description, docs } of values) {
    assert.ok(title.trim() && description.trim());
    assert.doesNotMatch(description, /[\r\n]/);
    if (docs) assert.match(docs, /^\/dashboards\/[a-z-]+\/$/);
  }
  for (const other of [
    "power-total",
    "water-total",
    "state-label",
    "divider",
    "section",
    "error",
    "custom:tile",
  ]) {
    assert.equal(cardTypes[other], undefined);
  }
});
