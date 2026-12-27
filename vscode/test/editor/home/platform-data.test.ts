import assert from "node:assert/strict";
import test from "node:test";

import { platformData } from "../../../src/editor/home/platform-data.ts";

test("merge classic IDs with per-scope snapshots and later additions", async () => {
  const events = new Map<string, (event: unknown) => void>();
  const calls: unknown[] = [];
  const data = platformData(
    {
      async request<T>(type: string, fields?: Record<string, unknown>) {
        assert.equal(type, "spook/editor/platform_schema");
        calls.push(fields);
        return { platforms: ["state", null, "bad key"] } as T;
      },
      async subscribe(type, _, listener) {
        assert.ok(!events.has(type));
        events.set(type, listener);
        return () => {
          events.delete(type);
        };
      },
    },
    ["platform.schema"],
  );
  assert.equal(events.size, 0);
  const first = data.catalog("trigger");
  const second = data.catalog("trigger");
  const conditions = data.catalog("condition");
  await Promise.resolve();
  const update = events.get("trigger_platforms/subscribe")!;
  update({
    "light.turned_on": { target: {} },
    "bad key": {},
    "bad.data": null,
  });
  events.get("condition_platforms/subscribe")!({
    "light.is_off": { fields: {} },
  });
  assert.deepEqual([...(await first).keys()], ["state", "light.turned_on"]);
  assert.deepEqual(await first, await second);
  assert.deepEqual([...(await conditions).keys()], ["state", "light.is_off"]);
  update({ "spook.flapping": { fields: { changes: {} } } });
  const trigger = await data.catalog("trigger");
  assert.deepEqual(
    [...trigger.keys()],
    ["state", "light.turned_on", "spook.flapping"],
  );
  assert.deepEqual(trigger.get("spook.flapping"), { fields: { changes: {} } });
  assert.deepEqual(calls, [{ kind: "trigger" }, { kind: "condition" }]);
  data.dispose();
  assert.equal(events.size, 0);
});

test("accept an early event and release a late subscription after disposal", async () => {
  let ack!: (stop: () => void) => void;
  let stopped = 0;
  const data = platformData(
    {
      async request<T>(): Promise<T> {
        throw Error("unsupported");
      },
      subscribe(_, __, listener) {
        listener({ "custom.example": {} });
        return new Promise((resolve) => {
          ack = resolve;
        });
      },
    },
    [],
  );
  assert.deepEqual(
    [...(await data.catalog("trigger")).keys()],
    ["custom.example"],
  );
  assert.equal((await data.schema("trigger", "custom.example")).size, 0);
  data.dispose();
  ack(() => stopped++);
  await Promise.resolve();
  assert.equal(stopped, 1);
  assert.equal((await data.catalog("trigger")).size, 0);
});

test("failed subscriptions leave classic platforms available and retry", async () => {
  let attempts = 0;
  const data = platformData(
    {
      async request<T>() {
        return { platforms: ["state"] } as T;
      },
      async subscribe(_, __, listener) {
        if (!attempts++) throw Error("offline");
        listener({ "light.is_on": {} });
        return () => {};
      },
    },
    ["platform.schema"],
  );
  assert.deepEqual([...(await data.catalog("condition")).keys()], ["state"]);
  assert.deepEqual(
    [...(await data.catalog("condition")).keys()],
    ["state", "light.is_on"],
  );
  data.dispose();
});

test("schema requests are shared per scope and platform, and retry after failures", async () => {
  const calls: unknown[] = [];
  const data = platformData(
    {
      async request<T>(type: string, fields?: Record<string, unknown>) {
        assert.equal(type, "spook/editor/platform_schema");
        calls.push(fields);
        if (calls.length === 1) throw Error("not available");
        return { schema: { properties: { changes: { minimum: 2 } } } } as T;
      },
    },
    ["platform.schema"],
  );
  const load = () => data.schema("trigger", "spook.flapping");
  assert.equal((await load()).size, 0);
  const [a, b] = await Promise.all([load(), load()]);
  assert.equal(a, b);
  assert.equal(a.get("changes")?.minimum, 2);
  await data.schema("condition", "spook.flapping");
  await data.schema("trigger", "invalid.name.extra");
  assert.deepEqual(calls, [
    { kind: "trigger", platform: "spook.flapping" },
    { kind: "trigger", platform: "spook.flapping" },
    { kind: "condition", platform: "spook.flapping" },
  ]);
});

test("repeat completions skip unavailable platform streams until reconnect", async () => {
  for (const code of ["unknown_command", "unauthorized"]) {
    const attempts: string[] = [];
    const connect = () =>
      platformData(
        {
          async request<T>() {
            return { platforms: ["state"] } as T;
          },
          async subscribe(type) {
            attempts.push(type);
            throw Object.assign(new Error(code), { code });
          },
        },
        ["platform.schema"],
      );

    const data = connect();
    for (const scope of [
      "trigger",
      "trigger",
      "condition",
      "condition",
    ] as const) {
      assert.deepEqual([...(await data.catalog(scope)).keys()], ["state"]);
    }
    assert.deepEqual(attempts, [
      "trigger_platforms/subscribe",
      "condition_platforms/subscribe",
    ]);
    data.dispose();
    const next = connect();
    await next.catalog("trigger");
    assert.equal(attempts.length, 3);
    next.dispose();
  }
});
