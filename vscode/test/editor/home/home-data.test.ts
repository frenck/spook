import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { whileTyping } from "../../../src/editor/home/cache.ts";
import { homeData, watchHome } from "../../../src/editor/home/home-data.ts";

function ownership(entity: string) {
  return [{ entity_id: entity, script_key: "wake", ownership: "managed" }];
}

function watch(
  data: ReturnType<typeof homeData>,
  onChange?: (type: string) => void,
) {
  const events = new Map<unknown, (event: unknown) => void>();
  const stop = watchHome(
    {
      async subscribe(_, fields, listener) {
        assert.ok(!events.has(fields.event_type));
        events.set(fields.event_type, listener);
        return () => {
          events.delete(fields.event_type);
        };
      },
    },
    data,
    onChange,
  );
  return { events, stop };
}

test("ownership follows entity registry renames even without the target registry", async () => {
  let entity = "script.first";
  let reads = 0;
  const data = homeData(
    {
      async request<T>(type: string) {
        assert.equal(type, "spook/editor/ownership");
        reads++;
        return ownership(entity) as T;
      },
    },
    ["editor.ownership"],
  );
  const { events, stop } = watch(data);
  assert.equal((await data.scripts()).entity("script.wake"), entity);
  assert.equal((await data.scripts()).action(entity), "script.wake");
  assert.equal(reads, 1);
  entity = "script.second";
  events.get("entity_registry_updated")!({
    data: { entity_id: entity, old_entity_id: "script.first" },
  });
  const updated = await data.scripts();
  assert.equal(updated.action("script.first"), undefined);
  assert.equal(updated.entity("script.wake"), entity);
  assert.equal(reads, 2);
  stop();
  await Promise.resolve();
  assert.equal(events.size, 0);
});

test("reloading a script invalidates an in-flight ownership read and preserves the new mapping", async () => {
  let finish!: (value: unknown) => void;
  const pending = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  let reads = 0;
  const data = homeData(
    {
      async request<T>(type: string) {
        assert.equal(type, "spook/editor/ownership");
        reads++;
        if (reads === 1) return (await pending) as T;
        return (reads === 2 ? [] : ownership("script.new")) as T;
      },
    },
    ["editor.ownership", "target.registry"],
  );
  const { events, stop } = watch(data);
  const old = data.scripts();
  const event = { data: { domain: "script", service: "wake" } };
  events.get("service_removed")!(event);
  assert.equal((await data.scripts()).entity("script.wake"), undefined);
  events.get("service_registered")!(event);
  assert.equal((await data.scripts()).entity("script.wake"), "script.new");
  finish(ownership("script.old"));
  const stale = await old;
  assert.equal(stale.entity("script.wake"), undefined);
  assert.equal(stale.action("script.old"), undefined);
  assert.equal((await data.scripts()).entity("script.wake"), "script.new");
  assert.equal(reads, 3);
  stop();
});

test("late service lists reuse the current catalog after a service disappears", async () => {
  let finish!: (value: unknown) => void;
  const pending = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  let reads = 0;
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "get_services");
      reads++;
      if (reads === 1) return (await pending) as T;
      return { light: { turn_on: {} } } as T;
    },
  });
  const { events, stop } = watch(data);
  const old = data.actions();
  events.get("service_removed")!({
    data: { domain: "script", service: "wake" },
  });
  const current = await data.actions();
  finish({ script: { wake: {} } });
  assert.equal(await old, current);
  assert.deepEqual(current.actions, [{ id: "light.turn_on" }]);
  assert.equal(current.known?.has("script.wake"), false);
  assert.equal(reads, 2);
  stop();
});

test("rapid service changes stop after one retry and leave availability unknown", async () => {
  let reads = 0;
  const data = homeData({
    async request<T>(type: string) {
      assert.equal(type, "get_services");
      if (++reads <= 2) data.invalidateActions();
      return { script: { wake: {} } } as T;
    },
  });
  assert.deepEqual(await data.actions(), {
    actions: [],
    services: undefined,
    known: undefined,
  });
  assert.equal(reads, 2);
  assert.ok((await data.actions()).known?.has("script.wake"));
});

test("service registration refreshes translated names and prevents late fields from leaking into the new catalog", async () => {
  let label = "Light pulse";
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_services") return { prism: { pulse: {} } } as T;
        if (type === "frontend/get_translations")
          return {
            resources: { "component.prism.services.pulse.name": label },
          } as T;
        assert.equal(type, "spook/editor/action_schema");
        const field = ++reads === 1 ? "old" : "pattern";
        await waiting;
        return { schema: { properties: { [field]: { type: "string" } } } } as T;
      },
    },
    ["action.schema"],
    "en",
  );
  const { events, stop } = watch(data);
  assert.equal((await data.actions()).actions[0].name, label);
  const old = data.schema("prism.pulse");
  label = "Prism pulse";
  events.get("service_registered")!({
    data: { domain: "prism", service: "pulse" },
  });
  release();
  assert.equal((await old).size, 0);
  assert.deepEqual([...(await data.schema("prism.pulse")).keys()], ["pattern"]);
  assert.equal((await data.actions()).actions[0].name, label);
  stop();
});

test("a scene saved elsewhere is heard, without reading the dashboards again", async () => {
  const data = homeData({
    request: () => assert.fail("nothing to read"),
  });
  data.dashboard.invalidate = () => assert.fail("no dashboard changed");
  const heard: string[] = [];
  const { events, stop } = watch(data, (type) => heard.push(type));
  events.get("scene_reloaded")!({});
  assert.deepEqual(heard, ["scene_reloaded"]);
  stop();
});

test("a change to what is ignored is heard, when the home can tell what is", () => {
  for (const known of [true, false]) {
    const data = homeData(
      { request: () => assert.fail("nothing to read") },
      known ? ["editor.ignored"] : [],
    );
    const heard: string[] = [];
    const { events, stop } = watch(data, (type) => heard.push(type));
    events.get("repairs_issue_registry_updated")?.({});
    assert.equal(heard.length, known ? 1 : 0);
    stop();
  }
});

test("an inventory never holds what the home said before a change", async () => {
  for (const type of ["spook/editor/target_registry", "get_states"]) {
    const answers: ((value: unknown) => void)[] = [];
    const now: Record<string, unknown> = {
      "spook/editor/target_registry": {
        entities: [],
        devices: [],
        areas: [],
        floors: [],
        labels: [],
      },
      get_states: [],
    };
    const data = homeData(
      {
        async request<T>(asked: string) {
          if (asked !== type) return now[asked] as T;
          return new Promise<T>((resolve) =>
            answers.push(resolve as (value: unknown) => void),
          );
        },
      },
      ["target.registry"],
    );
    const { events, stop } = watch(data);
    const changed = () => events.get("entity_registry_updated")!({});
    const old = {
      "spook/editor/target_registry": {
        ...(now["spook/editor/target_registry"] as object),
        entities: [{ id: "light.gone" }],
      },
      get_states: [{ entity_id: "light.gone", state: "on", attributes: {} }],
    }[type];

    const asked = data.inventory();
    await setImmediate();
    changed();
    answers[0](old);
    await setImmediate();
    assert.equal(answers.length, 2, "asks once more");
    answers[1](now[type]);
    const inventory = await asked;
    assert.ok(inventory);
    assert.equal(inventory.registry.lookup("entity", "light.gone"), undefined);
    assert.equal(inventory.states.has("light.gone"), false);

    // A home that keeps changing has no answer to rely on.
    changed();
    const busy = data.inventory();
    await setImmediate();
    changed();
    answers[2](old);
    await setImmediate();
    changed();
    answers[3](old);
    assert.equal(await busy, undefined);
    assert.equal(answers.length, 4);
    stop();
  }
});

test("the targets are asked again when they change halfway", async () => {
  const answers: ((value: unknown) => void)[] = [];
  const data = homeData(
    {
      request: <T>() =>
        new Promise<T>((resolve) =>
          answers.push(resolve as (value: unknown) => void),
        ),
    },
    ["target.registry"],
  );
  const { events, stop } = watch(data);
  const changed = () => events.get("device_registry_updated")!({});
  const home = (id: string) => ({ entities: [{ id }] });

  const asked = data.targets();
  changed();
  answers[0](home("light.old"));
  await setImmediate();
  assert.equal(answers.length, 2);
  answers[1](home("light.new"));
  const registry = await asked;
  assert.ok(registry?.lookup("entity", "light.new"));
  assert.equal(registry?.lookup("entity", "light.old"), undefined);

  // Nothing changed since, so this does not ask again.
  assert.equal(await data.targets(), registry);
  assert.equal(answers.length, 2);
  stop();
});

test("typing does not get all states every few seconds, a hover does", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  let reads = 0;
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states") reads++;
        return [{ entity_id: "light.hall", state: "on", attributes: {} }] as T;
      },
    },
    ["target.registry"],
  );

  for (let second = 0; second < 60; second++) {
    await data.entities(whileTyping);
    await data.inventory(whileTyping);
    t.mock.timers.tick(1000);
  }
  assert.equal(reads, 1);

  // What a hover got is good for the next check too.
  await data.entities();
  await data.entities();
  assert.equal(reads, 2);
  t.mock.timers.tick(59_000);
  await data.entities(whileTyping);
  assert.equal(reads, 2);
  await data.entities();
  assert.equal(reads, 3);

  // An entity that changed what it can do makes all of it out of date.
  data.invalidateEntities();
  await data.entities(whileTyping);
  assert.equal(reads, 4);
});
