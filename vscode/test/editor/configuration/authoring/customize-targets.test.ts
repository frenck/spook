import assert from "node:assert/strict";
import test from "node:test";

import { customizeTargets } from "../../../../src/editor/configuration/authoring/customize-targets.ts";
import type { Entity } from "../../../../src/editor/home/entities.ts";

const hall: Entity = { id: "light.hall", name: "Hall", state: "on" };
const porch: Entity = { id: "light.porch", name: "Hall", state: "off" };
const sensor: Entity = { id: "sensor.hall", state: "21" };

test("customize keeps distinct IDs with the same name and deduplicates repeated entities", () => {
  const targets = customizeTargets(
    [hall, porch, sensor, { ...hall }],
    "customize",
    new Set(),
  );
  assert.equal(targets.length, 3);
  for (const entity of [hall, porch, sensor]) {
    const row = targets.find(({ id }) => id === entity.id);
    assert.ok(row);
    assert.equal(row.name, entity.name);
    assert.equal(row.count, 1);
    assert.deepEqual(row.entity, entity);
  }
});

test("customize skips only entity IDs already present as keys", () => {
  const targets = customizeTargets(
    [hall, porch, sensor, hall],
    "customize",
    new Set(["light.hall", "sensor.hall"]),
  );
  assert.deepEqual(
    targets.map(({ id }) => id),
    ["light.porch"],
  );
});

test("customize_domain counts each distinct entity once per domain", () => {
  const targets = customizeTargets(
    [hall, sensor, porch, { ...hall }],
    "customize_domain",
    new Set(),
  );
  assert.deepEqual(targets.map(({ id, count }) => [id, count]).sort(), [
    ["light", 2],
    ["sensor", 1],
  ]);
  assert.ok(targets.every(({ entity }) => entity === undefined));
});

test("customize_domain omits existing domains and keeps the remaining counts", () => {
  const targets = customizeTargets(
    [hall, sensor, porch],
    "customize_domain",
    new Set(["sensor"]),
  );
  assert.deepEqual(
    targets.map(({ id, count }) => [id, count]),
    [["light", 2]],
  );
});
