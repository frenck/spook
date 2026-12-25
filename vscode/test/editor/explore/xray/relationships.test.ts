import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import { readXray } from "../../../../src/editor/explore/xray/relationships.ts";
import type { HomeData } from "../../../../src/editor/home/home-data.ts";
import { targetRegistry } from "../../../../src/editor/targets/target-registry.ts";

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
    result.usedBy.groups.get("Used by")?.map((link) => link.target.id),
    [automation, "sensor.first", "sensor.second", "home-main"],
  );
  assert.equal(
    result.usedBy.groups.get("Used by")?.[0].evidence,
    "Trigger, Condition",
  );
  assert.deepEqual(
    result.usedBy.groups
      .get("Indirect consumers")
      ?.map((link) => link.evidence),
    ["Names the device · Action", "Via area Hall"],
  );
  assert.deepEqual(result.uses.groups.get("Belongs to")?.[0].target, {
    kind: "device",
    id: bulb,
  });
  assert.ok(result.usedBy.notes.length);
  assert.ok(!JSON.stringify([...result.usedBy.groups]).includes("private"));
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
  const { uses, usedBy } = await readXray(remote, {
    kind: "entity",
    id: automation,
  });
  const { groups } = uses;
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
  // One side can fail while the other has its answer.
  assert.deepEqual(uses.notes, ["Some targets are unresolved."]);
  assert.equal(uses.coverage, "partial");
  assert.deepEqual(usedBy.notes, ["Spook could not read what uses this."]);
  assert.equal(usedBy.coverage, "failed");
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
  const { usedBy } = await readXray(remote, { kind: "device", id: hub }, {
    targets: async () => registry,
  } as HomeData);
  const { groups } = usedBy;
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
    const { uses, usedBy } = await readXray(remote, {
      kind: "entity",
      id: lamp,
    });
    assert.equal(uses.groups.size + usedBy.groups.size, 0);
    assert.deepEqual(uses.notes, ["Spook could not read what this uses."]);
    assert.deepEqual(usedBy.notes, ["Spook could not read what uses this."]);
  }
  const { remote, calls } = fixture({});
  remote.client.result.capabilities = [];
  await readXray(remote, { kind: "entity", id: lamp });
  assert.deepEqual(calls, []);
});

test("hub consumers stay indirect unless they also name the hub", async () => {
  const other = "c".repeat(32);
  const { remote } = fixture({
    thing: { entity_id: null, device_id: hub },
    uses: { automation: [{ id: automation, device: true, roles: ["starts"] }] },
    behind: {
      devices: [bulb],
      another_network: [other],
      uses: {
        automation: [
          {
            id: automation,
            devices: [bulb],
            entities: [lamp],
            roles: ["does"],
          },
        ],
        script: [
          {
            id: "script.dawn",
            devices: [other],
            device: true,
            another_network: true,
          },
        ],
      },
      reached: {
        scene: [
          {
            id: "scene.dusk",
            devices: [bulb],
            through: [{ kind: "area", name: "Hall" }],
          },
        ],
        script: [{ id: "script.unrelated", devices: [hub], device: true }],
      },
    },
  });
  const registry = targetRegistry({ devices: [{ id: bulb, name: "Bulb" }] });
  const { usedBy } = await readXray(remote, { kind: "device", id: hub }, {
    targets: async () => registry,
  } as HomeData);
  const { groups } = usedBy;
  const direct = groups.get("Used by")!;
  assert.equal(direct.length, 1);
  assert.equal(direct[0].source, "target");
  assert.match(direct[0].evidence, /Trigger.*Via Bulb.*Action/);
  const indirect = groups.get("Indirect consumers")!;
  assert.deepEqual(
    indirect.map((link) => link.target.id),
    ["script.dawn", "scene.dusk"],
  );
  assert.ok(indirect.every((link) => !link.source));
  assert.match(indirect[0].evidence, /another route/);
  assert.match(indirect[1].evidence, /Via Bulb.*Via area Hall/);
});

test("use registry names for scopes and helper members and keep missing script IDs", async () => {
  const { remote } = fixture(
    {
      thing: { entity_id: automation },
      uses: {
        helper: [
          {
            id: "sensor.first, sensor.second",
            name: "Shared",
            entities: [automation],
          },
        ],
      },
    },
    {
      place: { id: automation },
      entities: [{ entity_id: lamp, roles: ["checks"] }],
      calls: [{ id: "script.gone", known: false }],
      devices: { [bulb]: { how: ["area:hall"], roles: ["does"] } },
      hubs: { [hub]: 2 },
    },
  );
  const registry = targetRegistry({
    entities: [
      { id: "sensor.first", name: "First" },
      { id: "sensor.second", name: "Second" },
      { id: "script.gone", name: "Other script" },
    ],
    areas: [{ id: "hall", name: "Entrance" }],
  });
  const { uses, usedBy } = await readXray(
    remote,
    { kind: "entity", id: automation },
    { targets: async () => registry } as HomeData,
  );
  const { groups } = uses;
  assert.deepEqual(
    usedBy.groups.get("Used by")?.map((link) => link.name),
    ["First", "Second"],
  );
  assert.equal(groups.get("Calls")?.[0].name, "script.gone");
  assert.equal(groups.get("Calls")?.[0].source, "focus");
  assert.equal(groups.get("Uses")?.[0].source, "focus");
  assert.equal(groups.get("Targets devices")?.[0].source, undefined);
  assert.equal(
    groups.get("Targets devices")?.[0].evidence,
    "Via area Entrance · Action",
  );
  assert.match(groups.get("Depends on hubs")![0].evidence, /2 devices/);
});

test("only a complete answer says that there is nothing", async () => {
  const uses = { thing: { entity_id: lamp }, uses: {} };
  const read = (impact: unknown) =>
    readXray(fixture(impact).remote, { kind: "entity", id: lamp });
  const complete = await read(uses);
  assert.equal(complete.usedBy.coverage, "read");
  // Nobody asked what a light needs, so that is never a complete answer.
  assert.equal(complete.uses.coverage, "limited");

  const partial = await read({
    ...uses,
    not_read: { dashboards_not_loaded: ["rooms"] },
  });
  assert.equal(partial.usedBy.coverage, "partial");
  assert.deepEqual(partial.usedBy.notes, [
    "Not checked: 1 dashboard that did not load.",
  ]);
  assert.equal((await read(new Error("lost"))).usedBy.coverage, "failed");
});

test("what an automation uses is complete, or says that it is not", async () => {
  const impact = { thing: { entity_id: automation }, uses: {} };
  const read = async (reach: unknown) =>
    (
      await readXray(fixture(impact, reach).remote, {
        kind: "entity",
        id: automation,
      })
    ).uses.coverage;
  assert.equal(await read({ place: { id: automation } }), "read");
  assert.equal(
    await read({ place: { id: automation, unsure: ["template"] } }),
    "partial",
  );
  assert.equal(await read(new Error("lost")), "failed");
});

test("a device says it when its entities could not be read", async () => {
  const { remote } = fixture({
    thing: { entity_id: null, device_id: hub },
    uses: {},
  });
  const { usedBy } = await readXray(remote, { kind: "device", id: hub }, {
    targets: async () => {
      throw new Error("lost");
    },
  } as unknown as HomeData);
  assert.equal(usedBy.coverage, "failed");
  assert.deepEqual(usedBy.notes, [
    "Spook could not read which entities this device has.",
  ]);
});
