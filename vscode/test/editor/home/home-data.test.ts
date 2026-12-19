import assert from "node:assert/strict";
import test from "node:test";
import { homeData, watchHome } from "../../../src/editor/home/home-data.ts";

function ownership(entity: string) {
  return [{ entity_id: entity, script_key: "wake", ownership: "managed" }];
}

function watch(data: ReturnType<typeof homeData>) {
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
