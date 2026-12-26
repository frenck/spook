import assert from "node:assert/strict";
import test from "node:test";

import {
  type Branch,
  inventory,
  type Leaf,
} from "../../../../src/editor/explore/tree/inventory.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";

function paths(nodes: (Branch | Leaf)[], prefix = ""): string[] {
  return nodes.flatMap((node) => {
    const path = prefix + node.id;
    return node.kind === "entity" ? [path] : paths(node.children, path + "/");
  });
}

test("devices split by room override retain each entity exactly once", () => {
  const registry = targetRegistry({
    floors: [
      { id: "upper", name: "Upstairs" },
      { id: "lower", name: "Downstairs" },
    ],
    areas: [
      { id: "bedroom", floor_id: "upper", name: "Bedroom", labels: ["sleep"] },
      { id: "stairs", floor_id: "lower", aliases: ["Entry"] },
    ],
    devices: [
      {
        id: "multi",
        name: "Sensors",
        integrations: ["other_device_platform"],
        area_id: "bedroom",
        labels: ["motion"],
      },
    ],
    entities: [
      {
        id: "binary_sensor.room",
        device_id: "multi",
        labels: ["motion", "security"],
        name: "Room",
        aliases: ["PIR"],
        integrations: ["esphome"],
      },
      {
        id: "binary_sensor.steps",
        device_id: "multi",
        area_id: "stairs",
        disabled: true,
      },
      { id: "light.ceiling", area_id: "stairs" },
    ],
    labels: [{ id: "motion", name: "Occupancy" }],
  });
  const titles = { "component.esphome.title": "ESPHome" };
  const result = inventory(
    registry,
    [{ id: "binary_sensor.room", state: "unavailable", name: "Sleep sensor" }],
    titles,
  );
  assert.deepEqual(paths(result.roots), [
    "lower/stairs/multi/binary_sensor.steps",
    "lower/stairs/light.ceiling",
    "upper/bedroom/multi/binary_sensor.room",
  ]);
  assert.deepEqual(
    result.roots.map((floor) => floor.count),
    [2, 1],
  );
  const room = result.entities.get("binary_sensor.room")!;
  assert.equal(room.entity?.state, "unavailable");
  assert.equal(room.name, "Sleep sensor");
  assert.deepEqual(room.integrations, ["esphome"]);
  assert.equal(room.domainTitles, titles);
  assert.match(room.search, /esphome/);
  assert.match(room.search, /ESPHome/);
  assert.doesNotMatch(room.search, /other_device_platform/);
  assert.equal(room.detail, "Sensors · Bedroom · Upstairs");
  assert.deepEqual(
    [room.device, room.area, room.floor],
    ["multi", "bedroom", "upper"],
  );
  assert.deepEqual(room.labels, ["motion", "security", "sleep"]);
  for (const name of ["Sleep sensor", "Room", "PIR", "Occupancy", "Bedroom"])
    assert.ok(room.search.includes(name));
  const steps = result.entities.get("binary_sensor.steps")!;
  assert.equal(steps.disabled, true);
  assert.equal(steps.integrations, undefined);
  assert.equal(steps.entity, undefined);
  assert.equal(steps.area, "stairs");
  assert.deepEqual(result.deviceLocation("multi"), {
    floorName: "Upstairs",
    areaName: "Bedroom",
  });
  assert.equal(steps.floorName, "Downstairs");
  assert.deepEqual(steps.labels, ["motion"]);
  assert.match(steps.search, /Entry/);
  assert.doesNotMatch(steps.search, /Bedroom/);
});

test("incomplete registries retain empty branches and group missing links safely", () => {
  const registry = targetRegistry({
    floors: [{ id: "empty" }],
    areas: [{ id: "office", floor_id: "missing" }],
    devices: [{ id: "hub", area_id: "missing" }, { id: "orphan" }],
    entities: [
      { id: "switch.hub", device_id: "hub" },
      { id: "switch.office", device_id: "gone", area_id: "office" },
      { id: "switch.other", device_id: "missing" },
    ],
  });
  const { roots, entities } = inventory(registry, [
    { id: "input_boolean.helper", state: "on" },
  ]);
  assert.deepEqual(
    roots.map((branch) => [branch.id, branch.count]),
    [
      ["empty", 0],
      ["no-floor", 1],
      ["unassigned", 3],
    ],
  );
  assert.deepEqual(
    roots[2].children.map((node) => node.id),
    ["hub", "orphan", "input_boolean.helper", "switch.other"],
  );
  assert.equal(entities.get("switch.office")?.device, undefined);
  assert.deepEqual(paths(roots), [
    "no-floor/office/switch.office",
    "unassigned/hub/switch.hub",
    "unassigned/input_boolean.helper",
    "unassigned/switch.other",
  ]);
});

test("state-only homes sort by friendly names and refresh without mutating earlier snapshots", () => {
  const states = [
    { id: "sensor.first", name: "Meter 10", state: "5" },
    { id: "sensor.second", name: "Meter 2", state: "unknown" },
  ];
  const result = inventory(undefined, states);
  assert.deepEqual(paths(result.roots), [
    "unassigned/sensor.second",
    "unassigned/sensor.first",
  ]);
  assert.equal(result.entities.size, 2);
  assert.deepEqual(result.entities.get("sensor.second")?.labels, []);
  assert.equal(inventory(undefined, []).roots.length, 0);
  assert.equal(result.roots[0].count, 2);
});

test("domain and label groups retain disabled and state-only entities, deduplicate inherited labels and preserve the location tree", () => {
  const registry = targetRegistry({
    labels: [
      { id: "security", name: "Alarm" },
      { id: "energy", name: "Energy" },
    ],
    areas: [{ id: "office", labels: ["security"] }],
    devices: [{ id: "hub", area_id: "office", labels: ["energy"] }],
    entities: [
      {
        id: "light.room",
        device_id: "hub",
        labels: ["security"],
        disabled: true,
      },
      { id: "sensor.power", device_id: "hub" },
    ],
  });
  const result = inventory(registry, [
    { id: "sensor.extra", state: "unknown" },
  ]);
  assert.deepEqual(paths(result.groupedBy("label")), [
    "security/light.room",
    "security/sensor.power",
    "energy/light.room",
    "energy/sensor.power",
    "no-label/sensor.extra",
  ]);
  assert.deepEqual(
    result.groupedBy("domain").map((group) => [group.name, group.count]),
    [
      ["Light", 1],
      ["Sensor", 2],
    ],
  );
  assert.equal(result.groupedBy("location"), result.roots);
  assert.equal(result.entities.size, 3);
  assert.equal(result.entities.get("light.room")?.disabled, true);
});

test("definition sources follow entity registry platforms and managed domains", () => {
  const helpers = [
    "input_boolean",
    "input_select",
    "input_number",
    "input_text",
    "input_button",
    "input_datetime",
    "timer",
    "counter",
  ];
  const registry = targetRegistry({
    devices: [{ id: "hub", integrations: ["template"] }],
    entities: [
      { id: "sensor.first", integrations: ["template"] },
      { id: "sensor.second", device_id: "hub" },
      { id: "sensor.ambiguous", integrations: ["template", "other"] },
      { id: "scene.evening", integrations: ["homeassistant"] },
      { id: "scene.hue", integrations: ["hue"] },
      { id: "sensor.other", integrations: ["homeassistant"] },
      { id: "counter.other", integrations: ["timer"] },
      { id: "automation.start" },
      ...helpers.map((domain) => ({
        id: domain + ".test",
        integrations: [domain],
      })),
    ],
  });
  const { entities } = inventory(registry, [
    { id: "script.start", state: "off" },
    { id: "timer.extra", state: "active" },
  ]);
  for (const domain of helpers)
    assert.equal(entities.get(domain + ".test")?.source, "helper");
  assert.equal(entities.get("sensor.first")?.source, "template");
  assert.equal(entities.get("scene.evening")?.source, "scene");
  assert.equal(entities.get("script.start")?.source, "managed");
  assert.equal(entities.get("automation.start")?.source, "managed");
  for (const id of [
    "sensor.second",
    "sensor.ambiguous",
    "scene.hue",
    "sensor.other",
    "counter.other",
    "timer.extra",
  ]) {
    assert.ok(entities.has(id));
    assert.equal(entities.get(id)?.source, undefined, id);
  }
});

test("large inventories defer leaf ordering independently for each grouping", () => {
  const states = Array.from({ length: 2000 }, (_, i) => ({
    id: "sensor.meter_" + (2000 - i),
    name: "Meter " + (2000 - i),
    state: "on",
  }));
  const { roots, groupedBy, entities } = inventory(undefined, states);
  const domain = groupedBy("domain")[0];
  const labels = groupedBy("label")[0];
  for (const branch of [roots[0], domain, labels]) {
    assert.equal(branch.count, states.length);
    assert.equal(branch.members[0].name, "Meter 2000");
  }
  assert.equal(
    entities.get("sensor.meter_1")?.search,
    "sensor.meter_1 Meter 1",
  );
  assert.equal(domain.children[0].name, "Meter 1");
  assert.equal(domain.children[1].name, "Meter 2");
  assert.equal(domain.children.at(-1)?.name, "Meter 2000");
  assert.equal(groupedBy("domain")[0].children, domain.children);
  assert.equal(labels.members[0].name, "Meter 2000");
  assert.equal(roots[0].members[0].name, "Meter 2000");
  assert.equal(entities.values().next().value?.name, "Meter 2000");
});

test("search text reuses integration titles only within the same inventory", () => {
  const registry = targetRegistry({
    entities: [
      { id: "sensor.one", aliases: ["Entry"], integrations: ["demo", "other"] },
      { id: "sensor.two", integrations: ["demo"] },
    ],
  });
  let reads = 0;
  let translation = "First home";
  const titles = {
    get "component.demo.title"() {
      reads++;
      return translation;
    },
  };
  const states = [{ id: "sensor.one", name: "Door", state: "on" }];
  const first = inventory(registry, states, titles);
  const one = first.entities.get("sensor.one")!;
  const two = first.entities.get("sensor.two")!;
  assert.equal(reads, 1);

  translation = "Second home";
  states[0].name = "Window";
  const source = registry.lookup("entity", one.id)!;
  source.search = "Updated";
  source.integrations!.pop();
  const next = inventory(registry, states, titles);
  assert.equal(reads, 2);
  assert.equal(one.search, "sensor.one Entry Door demo First home other Other");
  assert.equal(two.search, "sensor.two demo First home");
  assert.equal(
    next.entities.get(one.id)?.search,
    "Updated Window demo Second home",
  );
  assert.equal(reads, 2);
});

test("floors follow levels up from ground, then down into basements, before unassigned", () => {
  const registry = targetRegistry({
    floors: [
      { id: "attic", level: 2 },
      { id: "cellar", level: -2 },
      { id: "basement", level: -1 },
      { id: "ground", level: 0 },
      { id: "first", level: 1 },
    ],
    areas: [{ id: "shed" }],
  });
  const { roots } = inventory(registry, [{ id: "sensor.other", state: "0" }]);
  assert.deepEqual(
    roots.map((row) => row.id),
    [
      "ground",
      "first",
      "attic",
      "basement",
      "cellar",
      "no-floor",
      "unassigned",
    ],
  );
});

test("without floors the rooms come first, and no group is empty", () => {
  const areas = [
    { id: "porch", name: "Porch" },
    { id: "kitchen", name: "Kitchen" },
  ];
  const entities = [{ id: "light.table", area_id: "kitchen" }];

  const flat = inventory(targetRegistry({ areas, entities }), []);
  assert.deepEqual(
    flat.roots.map((row) => [row.kind, row.name, row.count]),
    [
      ["area", "Kitchen", 1],
      ["area", "Porch", 0],
    ],
  );

  const floors = [{ id: "ground", name: "Ground floor" }];
  const { roots } = inventory(targetRegistry({ floors, areas, entities }), [
    { id: "sensor.other", state: "0" },
  ]);
  assert.deepEqual(
    roots.map((row) => row.name),
    ["Ground floor", "Other areas", "Not in an area"],
  );
});
