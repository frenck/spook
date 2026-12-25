import assert from "node:assert/strict";
import test from "node:test";

import { selectorCandidates } from "../../../src/editor/blueprints/candidates.ts";
import type { Entity } from "../../../src/editor/home/entities.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";

// Two areas on two floors, each with a device and a sensor. The garage hub is
// disabled and shares the kitchen area with the kitchen hub.
const registry = targetRegistry({
  entities: [
    {
      id: "light.kitchen_ceiling",
      device_id: "kitchen_hub",
      integrations: ["hue"],
    },
    {
      id: "sensor.kitchen_temperature",
      device_id: "kitchen_hub",
      integrations: ["hue"],
    },
    {
      id: "sensor.kitchen_humidity",
      device_id: "kitchen_hub",
      integrations: ["hue"],
    },
    {
      id: "light.office_lamp",
      device_id: "office_plug",
      integrations: ["zha"],
    },
    {
      id: "sensor.office_temperature",
      device_id: "office_plug",
      integrations: ["zha"],
    },
  ],
  devices: [
    {
      id: "kitchen_hub",
      name: "Kitchen hub",
      manufacturer: "Example",
      model: "Desk",
      model_id: "L23",
      area_id: "kitchen",
      integrations: ["hue"],
    },
    {
      id: "office_plug",
      name: "Office plug",
      manufacturer: "IKEA",
      model: "E1524",
      model_id: "P8",
      area_id: "office",
      integrations: ["zha"],
    },
    {
      id: "garage_hub",
      name: "Garage hub",
      area_id: "kitchen",
      integrations: ["hue"],
      disabled: true,
    },
  ],
  areas: [
    { id: "kitchen", name: "Kitchen", floor_id: "ground" },
    { id: "office", name: "Office", floor_id: "upstairs" },
  ],
  floors: [
    { id: "ground", name: "Ground floor" },
    { id: "upstairs", name: "Upstairs" },
  ],
  labels: [],
});

const states: Entity[] = [
  { id: "light.kitchen_ceiling", state: "on" },
  { id: "sensor.kitchen_temperature", state: "21", deviceClass: "temperature" },
  { id: "sensor.kitchen_humidity", state: "48", deviceClass: "humidity" },
  { id: "light.office_lamp", state: "off" },
  { id: "sensor.office_temperature", state: "19", deviceClass: "temperature" },
];

// Sorted IDs keep the assertions independent of listing order.
function ids(candidates: { id: string }[]) {
  return candidates.map((candidate) => candidate.id).sort();
}

test("list every area and floor with its name and location path", () => {
  const candidates = selectorCandidates(registry, states, {}, undefined, [
    "area",
    "floor",
  ]);

  assert.deepEqual(ids(candidates), [
    "ground",
    "kitchen",
    "office",
    "upstairs",
  ]);
  const kitchen = candidates.find((candidate) => candidate.id === "kitchen");
  assert.equal(kitchen?.name, "Kitchen");
  assert.equal(kitchen?.detail, "Ground floor");
});

test("a device integration filter narrows devices, areas and floors", () => {
  const candidates = selectorCandidates(
    registry,
    states,
    { device: { integration: "zha" } },
    undefined,
    ["area", "floor", "device"],
  );

  assert.deepEqual(
    ids(candidates.filter((candidate) => candidate.kind === "device")),
    ["office_plug"],
  );
  assert.deepEqual(
    ids(candidates.filter((candidate) => candidate.kind === "area")),
    ["office"],
  );
  assert.deepEqual(
    ids(candidates.filter((candidate) => candidate.kind === "floor")),
    ["upstairs"],
  );
});

test("entity filters match device class and integration together", () => {
  const hue = selectorCandidates(
    registry,
    states,
    { device_class: "temperature", integration: "hue" },
    "entity",
  );
  assert.deepEqual(ids(hue), ["sensor.kitchen_temperature"]);

  const zha = selectorCandidates(
    registry,
    states,
    { filter: { device_class: "temperature", integration: "zha" } },
    "entity",
  );
  assert.deepEqual(ids(zha), ["sensor.office_temperature"]);

  const temperature = selectorCandidates(
    registry,
    states,
    { entity: { filter: { device_class: "temperature" } } },
    undefined,
    ["entity"],
  );
  assert.deepEqual(ids(temperature), [
    "sensor.kitchen_temperature",
    "sensor.office_temperature",
  ]);
});

test("hardware metadata applies within each device filter alternative", () => {
  for (const filter of [
    { manufacturer: "IKEA" },
    { model: "E1524" },
    { model_id: "P8" },
  ]) {
    assert.deepEqual(
      ids(selectorCandidates(registry, states, { filter }, "device")),
      ["office_plug"],
    );
  }
  assert.deepEqual(
    ids(
      selectorCandidates(
        registry,
        states,
        {
          filter: [
            { manufacturer: "IKEA", model_id: "L23" },
            { integration: "hue", model: "E1524" },
          ],
        },
        "device",
      ),
    ),
    [],
  );
  assert.deepEqual(
    ids(
      selectorCandidates(
        registry,
        states,
        { filter: { domain: "light", device: { model_id: "P8" } } },
        "entity",
      ),
    ),
    ["light.office_lamp"],
  );
});

test("filter groups by the same member's integration, domain and device class", () => {
  for (const [kind, id] of [
    ["device", "kitchen_hub"],
    ["area", "kitchen"],
    ["floor", "ground"],
  ] as const) {
    const entity = [
      { domain: "sensor", device_class: "humidity", integration: "hue" },
      { domain: "light", device_class: "temperature" },
    ];
    assert.deepEqual(
      ids(selectorCandidates(registry, states, { entity }, kind)),
      [id],
    );
    assert.deepEqual(
      ids(
        selectorCandidates(
          registry,
          states,
          {
            entity: {
              domain: "sensor",
              device_class: "humidity",
              integration: "zha",
            },
          },
          kind,
        ),
      ),
      [],
    );
  }
});

test("older snapshots with missing model data still offer known devices", () => {
  const older = targetRegistry({ devices: [{ id: "old" }] });
  assert.deepEqual(
    ids(
      selectorCandidates(older, [], { filter: { model: "Unknown" } }, "device"),
    ),
    ["old"],
  );
});

test("disabled devices are excluded while plain eligible devices stay", () => {
  const devices = selectorCandidates(registry, states, {}, "device");
  assert.deepEqual(ids(devices), ["kitchen_hub", "office_plug"]);

  // The garage hub shares the hue integration but is disabled.
  const hue = selectorCandidates(
    registry,
    states,
    { integration: "hue" },
    "device",
  );
  assert.deepEqual(ids(hue), ["kitchen_hub"]);
});

test("alternative filters do not match across branches", () => {
  const entities = selectorCandidates(
    registry,
    states,
    {
      filter: [
        { domain: "light", integration: "hue" },
        { domain: "sensor", integration: "zha" },
      ],
    },
    "entity",
  );
  // A light on zha and a sensor on hue each satisfy only half of a branch.
  assert.deepEqual(ids(entities), [
    "light.kitchen_ceiling",
    "sensor.office_temperature",
  ]);

  const sensors = selectorCandidates(
    registry,
    states,
    {
      filter: [
        { domain: "sensor", device_class: "temperature" },
        { domain: "light", device_class: "humidity" },
      ],
    },
    "entity",
  );
  // The humidity sensor matches the second branch's class, not its domain.
  assert.deepEqual(ids(sensors), [
    "sensor.kitchen_temperature",
    "sensor.office_temperature",
  ]);
});
