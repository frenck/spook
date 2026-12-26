import assert from "node:assert/strict";
import test from "node:test";

import type { Leaf } from "../../../src/editor/explore/tree/inventory.ts";
import { entityCatalog } from "../../../src/editor/home/entities.ts";
import { watchReading } from "../../../src/editor/watch/reading.ts";

function leaf(domain: string, state: string, attributes = {}): Leaf {
  const id = domain + ".hall";
  const [entity] = entityCatalog([{ entity_id: id, state, attributes }]);
  return { kind: "entity", id, name: "Hall", search: id, labels: [], entity };
}

test("watch distinguishes automation enablement and script activity from registry state", () => {
  assert.equal(watchReading(leaf("automation", "on")), "Enabled");
  assert.equal(watchReading(leaf("automation", "off")), "Disabled");
  assert.equal(watchReading(leaf("script", "on")), "Running");
  assert.equal(watchReading(leaf("script", "off")), "Idle");
  for (const domain of ["script", "automation"]) {
    const row = leaf(domain, "off");
    assert.equal(
      watchReading({ ...row, disabled: true }),
      "Disabled in registry",
    );
    assert.equal(
      watchReading({ ...row, entity: undefined }),
      "No current state",
    );
    assert.equal(watchReading(leaf(domain, "unavailable")), "Unavailable");
    assert.equal(watchReading(leaf(domain, "unknown")), "Unknown");
  }
});

test("show an absolute localized trigger date and time independent of row age", () => {
  const triggered = "2026-03-04T20:25:00+01:00";
  const time = Date.parse(triggered);
  const local = new Date(time).toLocaleString(undefined, {
    dateStyle: "short",
    timeStyle: "short",
  });
  for (const [domain, status] of [
    ["script", "Idle"],
    ["automation", "Disabled"],
  ]) {
    const row = leaf(domain, "off", { last_triggered: triggered });
    assert.equal(
      watchReading(row, undefined, time),
      status + " · Last triggered " + local,
    );
    assert.equal(
      watchReading(row, undefined, time + 86400000),
      watchReading(row, undefined, time),
    );
    // The home's clock may run a little ahead, but not by an hour.
    assert.equal(
      watchReading(row, undefined, time - 5000),
      watchReading(row, undefined, time),
    );
    assert.equal(watchReading(row, undefined, time - 3_600_000), status);
    assert.equal(
      watchReading(leaf(domain, "off", { last_triggered: "invalid" })),
      status,
    );
  }
});

test("ordinary watches retain their reading and unit", () => {
  assert.equal(
    watchReading(leaf("sensor", "21", { unit_of_measurement: "°C" })),
    "21 °C",
  );
  assert.equal(watchReading(leaf("switch", "off")), "off");
});
