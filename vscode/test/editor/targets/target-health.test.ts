import assert from "node:assert/strict";
import test from "node:test";

import { homeData } from "../../../src/editor/home/home-data.ts";
import {
  availableReplacement,
  EntityRenames,
  needsRepair,
  replacements,
  targetIssues,
} from "../../../src/editor/targets/target-health.ts";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";

const registry = targetRegistry({
  entities: [{ id: "sensor.idle" }, { id: "sensor.old", disabled: true }],
  areas: [{ id: "kitchen" }],
  devices: [],
  labels: [],
  floors: [],
});
const states = new Map(
  ["unavailable", "unknown", "on"].map((state) => [
    "sensor." + state,
    { id: "sensor." + state, state },
  ]),
);
function ref(id: string) {
  return { kind: "entity" as const, id, start: 0, end: id.length };
}
test("a missing live state does not imply a missing entity", () => {
  const issues = targetIssues(
    [
      ...["idle", "on", "old", "unknown", "unavailable", "missing"].map((id) =>
        ref("sensor." + id),
      ),
      { ...ref("kitchen"), kind: "area" },
      { ...ref("outside"), kind: "area" },
    ],
    { registry, states },
  );
  assert.deepEqual(
    issues.map((issue) => issue.status),
    ["inactive", "disabled", "unknown", "unavailable", "missing", "missing"],
  );
  assert.deepEqual(
    issues.filter(needsRepair).map((issue) => issue.ref.id),
    ["sensor.old", "sensor.missing", "outside"],
  );
  assert.deepEqual(
    replacements({ registry, states }, "entity").map((target) => target.id),
    ["sensor.idle", "sensor.unavailable", "sensor.unknown", "sensor.on"],
  );
});
test("registry rename evidence follows chains and expires on removal or ID reuse", () => {
  const names = new EntityRenames();
  function event(action: string, id: string, old?: string) {
    names.observe({ data: { action, entity_id: id, old_entity_id: old } });
  }
  event("update", "light.b", "light.a");
  event("update", "light.c", "light.b");
  assert.equal(names.lookup(ref("light.a")), "light.c");
  event("create", "light.a");
  assert.equal(names.lookup(ref("light.a")), undefined);
  event("remove", "light.c");
  assert.equal(names.lookup(ref("light.b")), undefined);
});
test("incomplete registry or state payloads cannot generate missing-target warnings", async () => {
  const full = { entities: [], devices: [], areas: [], floors: [], labels: [] };
  for (const [entries, states] of [
    [{}, []],
    [full, null],
    [full, [{}]],
    [{ ...full, areas: [{}] }, []],
  ]) {
    const data = homeData(
      {
        async request<T>(type: string) {
          return (type === "get_states" ? states : entries) as T;
        },
      },
      ["target.registry"],
    );
    assert.equal(await data.inventory(), undefined);
  }
});

test("device availability requires every enabled member to report unavailable", () => {
  const device = { ...ref("desk"), kind: "device" as const };
  const full = {
    devices: [{ id: "desk" }],
    areas: [],
    labels: [],
    floors: [],
    entities: [
      { id: "sensor.unavailable", device_id: "desk" },
      { id: "sensor.idle", device_id: "desk", disabled: true },
    ],
  };
  const check = (entries: unknown) =>
    targetIssues([device], { registry: targetRegistry(entries), states });
  const [issue] = check(full);
  assert.equal(issue.status, "unavailable");
  assert.match(
    issue.message,
    /enabled entities on this device are unavailable/,
  );
  assert.equal(needsRepair(issue), false);
  for (const id of ["unknown", "on", "missing"]) {
    assert.deepEqual(
      check({
        ...full,
        entities: [...full.entities, { id: "sensor." + id, device_id: "desk" }],
      }),
      [],
    );
  }
  assert.deepEqual(check({ ...full, entities: [] }), []);
  assert.deepEqual(check({ ...full, entities: full.entities.slice(1) }), []);
  assert.deepEqual(check({ ...full, floors: undefined }), []);
  assert.equal(
    check({ ...full, devices: [{ id: "desk", disabled: true }] })[0].status,
    "disabled",
  );
});

test("confirmed rename history distinguishes missing entities from reused IDs and guesses", () => {
  const snapshot = targetRegistry({
    entities: [{ id: "sensor.current" }, { id: "sensor.reused" }],
    areas: [],
    devices: [],
    labels: [],
    floors: [],
    entity_renames: {
      "sensor.previous": "sensor.current",
      "sensor.reused": "sensor.current",
      "sensor.on": "sensor.current",
      "sensor.deleted": "sensor.gone",
      "light.previous": "sensor.current",
      "sensor.bad": 12,
    },
  });
  const found = targetIssues(
    [
      "sensor.previous",
      "sensor.reused",
      "sensor.on",
      "sensor.deleted",
      "light.previous",
      "sensor.bad",
    ].map(ref),
    { registry: snapshot, states },
  ).filter(needsRepair);
  assert.deepEqual(
    found.map((item) => item.renamedTo),
    ["sensor.current", undefined, undefined, undefined],
  );
  assert.match(
    found[0].message,
    /sensor\.previous.*renamed to.*sensor\.current/,
  );
});

test("replacement validation uses one lookup and honors disabled registry entries over stale states", () => {
  const inventory = {
    registry: {
      ...registry,
      list: () => assert.fail("unexpected registry sort"),
    },
    states: new Map(states).set("sensor.old", {
      id: "sensor.old",
      state: "on",
    }),
  };
  assert.equal(availableReplacement(inventory, "entity", "sensor.idle"), true);
  assert.equal(availableReplacement(inventory, "entity", "sensor.old"), false);
  assert.equal(availableReplacement(inventory, "entity", "sensor.on"), true);
  assert.equal(
    availableReplacement(inventory, "entity", "sensor.missing"),
    false,
  );
  assert.equal(availableReplacement(inventory, "area", "sensor.on"), false);
  assert.equal(availableReplacement(inventory, "area", "kitchen"), true);
  assert.equal(replacements(inventory, "entity").length, 4);
});
