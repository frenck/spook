import assert from "node:assert/strict";
import test from "node:test";
import type { Remote } from "../../../../src/connection/session.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";
import { readXray } from "../../../../src/editor/explore/xray/relationships.ts";

const lamp = "light.hall";
const hub = "a".repeat(32);
const bulb = "b".repeat(32);
const automation = "automation.hall";
function fixture(impact: unknown, reach?: unknown) {
  const calls: unknown[] = [];
  const remote = {
    client: {
      result: { capabilities: ["xray.browse"] },
      async request(type: string, fields: unknown) {
        calls.push([type, fields]);
        const value = type === "spook/xray/impact" ? impact : reach;
        if (value instanceof Error) throw value;
        return value;
      },
    },
  } as unknown as Remote;
  return { remote, calls };
}

test("distinguish consumers that name an entity from those targeting its device or area", async () => {
  const { remote, calls } = fixture({
    thing: { entity_id: lamp, device_id: bulb },
    uses: {
      automation: [
        {
          id: automation,
          entities: [lamp],
          roles: ["starts", "checks"],
          name: "Lights",
          edit_url: "private",
        },
      ],
      script: [
        { id: "script.hall", device: true, entities: [], roles: ["does"] },
      ],
      scene: [
        { id: "scene.arrive", through: [{ kind: "area", name: "Hall" }] },
      ],
      dashboard: [{ id: "home-main", entities: [lamp], roles: ["shows"] }],
      helper: [{ id: "sensor.first, sensor.second", entities: [lamp] }],
      template: [{ id: "sensor.unrelated", entities: ["light.other"] }],
    },
    not_read: { unsure: [{ name: "private" }] },
  });
  const result = await readXray(remote, { kind: "entity", id: lamp });
  assert.deepEqual(calls, [["spook/xray/impact", { entity_id: lamp }]]);
  assert.deepEqual(
    result.groups.get("Used by")?.map((link) => link.target.id),
    [automation, "sensor.first", "sensor.second", "home-main"],
  );
  assert.equal(
    result.groups.get("Used by")?.[0].evidence,
    "Trigger, Condition",
  );
  assert.deepEqual(
    result.groups.get("Indirect consumers")?.map((link) => link.evidence),
    ["Names the device · Action", "Via area Hall"],
  );
  assert.deepEqual(result.groups.get("Belongs to")?.[0].target, {
    kind: "device",
    id: bulb,
  });
  assert.ok(result.notes.length);
  assert.ok(!JSON.stringify([...result.groups]).includes("private"));
});

test("show script calls once, preserve missing targets and keep hub dependencies distinct", async () => {
  const { remote, calls } = fixture(new Error("unauthorized"), {
    place: { id: automation, unsure: ["template"] },
    calls: [
      { id: "script.dawn", known: true },
      { id: "script.gone", known: false },
    ],
    entities: [
      { entity_id: "script.dawn" },
      { entity_id: lamp, roles: ["does"] },
    ],
    devices: { [bulb]: { how: ["entity"] } },
    hubs: { [hub]: 1 },
  });
  const { groups, notes } = await readXray(remote, {
    kind: "entity",
    id: automation,
  });
  assert.deepEqual(calls.at(-1), ["spook/xray/reach", { place: automation }]);
  assert.deepEqual(
    groups.get("Calls")?.map((link) => link.missing),
    [false, true],
  );
  assert.deepEqual(
    groups.get("Uses")?.map((link) => link.target.id),
    [lamp],
  );
  assert.ok(!groups.has("Targets devices"));
  assert.equal(groups.get("Depends on hubs")?.[0].target.id, hub);
  assert.deepEqual(notes, [
    "Some targets are unresolved.",
    "Consumers unavailable.",
  ]);
});

test("device drilldown distinguishes downstream routes and links the device's own entities", async () => {
  const { remote, calls } = fixture({
    thing: { entity_id: null, device_id: hub },
    uses: {},
    behind: { devices: [bulb], another_network: ["c".repeat(32)] },
  });
  const registry = targetRegistry({
    devices: [{ id: hub }, { id: bulb, name: "Bulb" }],
    entities: [
      { id: "sensor.hub", device_id: hub },
      { id: lamp, device_id: bulb },
    ],
  });
  const { groups } = await readXray(remote, { kind: "device", id: hub }, {
    targets: async () => registry,
  } as HomeData);
  assert.deepEqual(calls, [["spook/xray/impact", { device_id: hub }]]);
  assert.equal(groups.get("Downstream devices")?.[0].name, "Bulb");
  assert.match(groups.get("Downstream devices")![1].evidence, /another route/);
  assert.deepEqual(
    groups.get("Entities on this device")?.map((link) => link.target.id),
    ["sensor.hub"],
  );
});

test("permission failures, invalid responses and cross-entity data never create links", async () => {
  for (const payload of [
    new Error("private"),
    null,
    {
      thing: { entity_id: "light.other" },
      uses: { script: [{ id: "script.test", entities: [lamp] }] },
    },
  ]) {
    const { remote } = fixture(payload);
    const { groups, notes } = await readXray(remote, {
      kind: "entity",
      id: lamp,
    });
    assert.equal(groups.size, 0);
    assert.deepEqual(notes, ["Consumers unavailable."]);
  }
  const { remote, calls } = fixture({});
  remote.client.result.capabilities = [];
  await readXray(remote, { kind: "entity", id: lamp });
  assert.deepEqual(calls, []);
});
