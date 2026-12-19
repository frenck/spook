import assert from "node:assert/strict";
import test from "node:test";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";

const registry = targetRegistry({
  entities: [
    {
      id: "light.bulb",
      name: "Bulb",
      aliases: ["Reading lamp"],
      device_id: "d1",
      labels: ["night"],
    },
    { id: "sensor.lux", device_id: "d1", area_id: "porch" },
    { id: "sensor.power", device_id: "d2", disabled: true },
  ],
  devices: [
    { id: "d1", name: "Desk", area_id: "study", labels: ["work"] },
    { id: "d2", name: "Desk", area_id: "porch" },
  ],
  areas: [
    {
      id: "study",
      name: "Office",
      aliases: ["Library"],
      floor_id: "upper",
      labels: ["quiet"],
    },
    { id: "porch", name: "Porch", floor_id: "lower" },
    { id: "empty", name: "Unassigned" },
  ],
  floors: [
    { id: "upper", name: "Upstairs", aliases: ["Attic"] },
    { id: "lower", name: "Ground" },
  ],
  labels: [
    { id: "night", name: "Night lights" },
    { id: "work", name: "Workspace" },
    { id: "quiet", name: "Quiet spaces" },
  ],
});

test("search includes the entity's aliases, inherited location and labels", () => {
  const bulb = registry.lookup("entity", "light.bulb")!;
  assert.equal(bulb.detail, "Desk · Office · Upstairs");
  for (const query of [
    "light.bulb",
    "Bulb",
    "Reading lamp",
    "Library",
    "Attic",
    "Night lights",
    "Workspace",
    "Quiet spaces",
  ])
    assert.ok(bulb.search.includes(query), query);
  const lux = registry.lookup("entity", "sensor.lux")!;
  assert.equal(lux.detail, "Desk · Porch · Ground");
  assert.ok(!lux.search.includes("Office"));
  assert.equal(registry.lookup("entity", "sensor.power")?.disabled, true);
});

test("filter named groups by known member domains and retain uncertain groups", () => {
  const lights = ["light"];
  assert.deepEqual(
    registry.list("device", lights).map((item) => item.id),
    ["d1"],
  );
  assert.deepEqual(
    registry.list("area", lights).map((item) => item.id),
    ["study", "empty"],
  );
  assert.deepEqual(
    registry.list("floor", lights).map((item) => item.id),
    ["upper"],
  );
  assert.deepEqual(
    registry.list("label", ["sensor"]).map((item) => item.id),
    ["work"],
  );
  assert.deepEqual(
    registry.list("entity", lights).map((item) => item.id),
    ["light.bulb"],
  );
  assert.deepEqual(
    registry.list("device", ["light", "sensor"]).map((item) => item.detail),
    ["Office · Upstairs", "Porch · Ground"],
  );
});

test("ignore malformed records and tolerate missing links or partial registries", () => {
  assert.deepEqual(targetRegistry(null).list("device"), []);
  const partial = targetRegistry({
    entities: [
      null,
      {},
      { id: "invalid" },
      {
        id: "sensor.out",
        device_id: "gone",
        aliases: [null, 2, "Bad\nname", "Valid"],
      },
    ],
    labels: {},
    devices: [{ id: "bad: key" }, { id: 1 }],
    areas: [{ id: "A-1", name: " Hall " }],
  });
  assert.deepEqual(partial.list("entity"), [
    { id: "sensor.out", search: "sensor.out Valid" },
  ]);
  assert.deepEqual(partial.list("device"), []);
  assert.deepEqual(partial.list("label"), []);
  assert.equal(partial.lookup("area", "A-1")?.name, "Hall");
  assert.equal(partial.lookup("device", "gone"), undefined);
});

test("selector integrations come from the home and exclude malformed domains", () => {
  const targets = targetRegistry({
    entities: [{ id: "light.hall", integrations: ["hue", "bad name", null] }],
    devices: [{ id: "dev", integrations: ["hue", "matter"] }],
  });
  assert.deepEqual(targets.lookup("entity", "light.hall")?.integrations, [
    "hue",
  ]);
  assert.deepEqual(targets.lookup("device", "dev")?.integrations, [
    "hue",
    "matter",
  ]);
});
