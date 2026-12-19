import assert from "node:assert/strict";
import test from "node:test";
import { targetRegistry } from "../../../src/editor/targets/target-registry.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";
import {
  EntityRenames,
  needsRepair,
  replacements,
  targetIssues,
} from "../../../src/editor/targets/target-health.ts";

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
