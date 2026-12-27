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

test("preserve hidden only when true, separate from disabled", () => {
  const targets = targetRegistry({
    entities: [
      { id: "light.hidden", hidden: true },
      { id: "light.shown", hidden: false },
      { id: "light.plain" },
      { id: "light.off", disabled: true },
    ],
  });
  const hidden = targets.lookup("entity", "light.hidden");
  assert.equal(hidden?.hidden, true);
  assert.equal(hidden?.disabled, undefined);
  assert.equal(targets.lookup("entity", "light.shown")?.hidden, undefined);
  assert.equal(targets.lookup("entity", "light.plain")?.hidden, undefined);
  const off = targets.lookup("entity", "light.off");
  assert.equal(off?.hidden, undefined);
  assert.equal(off?.disabled, true);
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

test("group members respect entity area overrides without losing the device", () => {
  assert.deepEqual(registry.members?.("device", "d1"), [
    "light.bulb",
    "sensor.lux",
  ]);
  assert.deepEqual(registry.members?.("area", "study"), ["light.bulb"]);
  assert.deepEqual(registry.members?.("floor", "upper"), ["light.bulb"]);
  assert.deepEqual(registry.members?.("area", "porch"), [
    "sensor.lux",
    "sensor.power",
  ]);
  assert.deepEqual(registry.members?.("floor", "lower"), [
    "sensor.lux",
    "sensor.power",
  ]);
});

test("label membership combines entity, device and effective area assignments once", () => {
  assert.deepEqual(registry.members?.("label", "night"), ["light.bulb"]);
  assert.deepEqual(registry.members?.("label", "work"), [
    "light.bulb",
    "sensor.lux",
  ]);
  assert.deepEqual(registry.members?.("label", "quiet"), ["light.bulb"]);
  const targets = targetRegistry({
    entities: [
      { id: "light.one", device_id: "d", labels: ["shared"] },
      { id: "light.two", area_id: "a" },
    ],
    devices: [{ id: "d", area_id: "a", labels: ["shared"] }],
    areas: [{ id: "a", floor_id: "f", labels: ["shared"] }],
    floors: [{ id: "f", labels: ["other"] }],
    labels: [{ id: "shared" }, { id: "other" }],
  });
  assert.deepEqual(targets.members?.("label", "shared"), [
    "light.one",
    "light.two",
  ]);
  assert.deepEqual(targets.members?.("label", "other"), []);
});

test("distinguish empty groups from unknown or incomplete membership", () => {
  assert.deepEqual(registry.members?.("area", "empty"), []);
  assert.equal(registry.members?.("area", "missing"), undefined);
  assert.equal(registry.members?.("entity", "light.bulb"), undefined);
  const partial = targetRegistry({ devices: [{ id: "d" }] });
  assert.equal(partial.members?.("device", "d"), undefined);
});

test("context fields follow the effective area and only include named relationships", () => {
  assert.deepEqual(registry.contextFields?.("light.bulb"), [
    "device_name",
    "area_name",
    "floor_name",
  ]);
  assert.deepEqual(registry.contextFields?.("light.missing"), []);
  const partial = targetRegistry({
    entities: [
      { id: "sensor.override", device_id: "d", area_id: "other" },
      { id: "sensor.missing", device_id: "d", area_id: "gone" },
      { id: "sensor.unnamed", device_id: "unnamed" },
      { id: "sensor.direct", area_id: "main" },
    ],
    devices: [
      { id: "d", name: "Desk", area_id: "main", via_device_id: "hub" },
      { id: "hub", name: "Hub" },
      { id: "unnamed", name: " ", aliases: ["Alias"], area_id: "other" },
    ],
    areas: [
      { id: "main", name: "Office", floor_id: "up" },
      { id: "other", name: "Porch", floor_id: "down" },
    ],
    floors: [{ id: "up", name: "Upstairs" }, { id: "down" }],
  });
  assert.deepEqual(partial.contextFields?.("sensor.override"), [
    "device_name",
    "area_name",
  ]);
  assert.deepEqual(partial.contextFields?.("sensor.missing"), ["device_name"]);
  assert.deepEqual(partial.contextFields?.("sensor.unnamed"), ["area_name"]);
  assert.deepEqual(partial.contextFields?.("sensor.direct"), [
    "area_name",
    "floor_name",
  ]);
});

test("a target reaches what Home Assistant gives it, not everything in it", () => {
  const small = targetRegistry({
    entities: [
      { id: "light.lamp", device_id: "lamp" },
      { id: "light.hidden", device_id: "lamp", hidden: true },
      { id: "light.setting", device_id: "lamp", category: "config" },
      { id: "light.off", device_id: "lamp", disabled: true },
      { id: "light.elsewhere", device_id: "lamp", area_id: "hall" },
      { id: "switch.part", device_id: "part" },
    ],
    devices: [
      { id: "lamp", area_id: "study", labels: ["work"] },
      { id: "part", parent_id: "lamp", area_id: "hall" },
    ],
    areas: [{ id: "study", floor_id: "up" }, { id: "hall" }],
    floors: [{ id: "up" }],
    labels: [{ id: "work" }],
  });
  assert.deepEqual(small.reach!("area", "study"), ["light.lamp"]);
  assert.deepEqual(small.reach!("floor", "up"), ["light.lamp"]);
  assert.deepEqual(small.reach!("area", "hall"), [
    "light.elsewhere",
    "switch.part",
  ]);
  // A device takes its parts along, wherever those are.
  const device = ["light.lamp", "light.elsewhere", "switch.part"];
  assert.deepEqual(small.reach!("device", "lamp"), device);
  assert.deepEqual(small.reach!("label", "work"), device);
  assert.deepEqual(
    small.reach!("area", "study", { hidden: true, secondary: true }),
    ["light.lamp", "light.hidden", "light.setting"],
  );
  assert.equal(small.reach!("area", "gone"), undefined);
  assert.equal(
    targetRegistry({ areas: [{ id: "hall" }] }).reach?.("area", "hall"),
    undefined,
  );
});

test("only a name that more of them have needs a place to tell them apart", () => {
  const registry = targetRegistry({
    entities: [
      { id: "light.hue_1", name: "Ceiling", device_id: "kitchen_lamp" },
      { id: "light.hue_2", name: "Ceiling", area_id: "attic" },
      { id: "light.hue_3", name: "Ceiling", device_id: "loose" },
      { id: "light.hue_4", name: "Ceiling" },
      { id: "light.desk", name: "Desk", area_id: "attic" },
      { id: "light.old", name: "Desk", area_id: "kitchen", disabled: true },
      { id: "light.nameless", area_id: "attic" },
    ],
    devices: [
      { id: "kitchen_lamp", name: "Lamp", area_id: "kitchen" },
      { id: "loose", name: "Lamp" },
    ],
    areas: [
      { id: "kitchen", name: "Kitchen" },
      { id: "attic", name: "Attic" },
    ],
  });
  const place = (id: string) => registry.placeOfNamesake("entity", id);
  assert.equal(place("light.hue_1"), "Kitchen");
  assert.equal(place("light.hue_2"), "Attic");
  assert.equal(place("light.hue_3"), "Lamp");
  assert.equal(place("light.hue_4"), undefined);
  assert.equal(place("light.desk"), undefined);
  assert.equal(place("light.nameless"), undefined);
  assert.equal(place("light.gone"), undefined);
  assert.equal(registry.placeOfNamesake("device", "kitchen_lamp"), "Kitchen");
  assert.equal(registry.placeOfNamesake("area", "kitchen"), undefined);
});

test("an entity has its own labels, and those of its device and its area", () => {
  const registry = targetRegistry({
    entities: [
      { id: "light.lamp", device_id: "lamp", labels: ["night"] },
      { id: "light.plain" },
    ],
    devices: [{ id: "lamp", area_id: "attic", labels: ["night", "guests"] }],
    areas: [{ id: "attic", labels: ["upstairs"] }],
    labels: [
      { id: "night", name: "Night light" },
      { id: "guests", name: "Guests" },
      { id: "upstairs" },
    ],
  });
  assert.deepEqual(registry.lookup("entity", "light.lamp")?.labelNames, [
    "Night light",
    "Guests",
    "upstairs",
  ]);
  assert.equal(registry.lookup("entity", "light.plain")?.labelNames, undefined);
});
