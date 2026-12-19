import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { Remote } from "../../../../src/connection/session.ts";
import { watchList } from "../../../../src/editor/explore/tree/watch.ts";

const lamp = "light.hall";
const fan = "fan.kitchen";

function host() {
  const storage = new Map<string, unknown>();
  const subscriptions: {
    home: string;
    ids: string[];
    send: (event: unknown) => void;
    ack: () => void;
    fail: () => void;
    stopped: boolean;
  }[] = [];
  function remote(home: string) {
    return {
      home,
      client: {
        subscribe(
          type: string,
          fields: { entity_ids: string[] },
          send: (event: unknown) => void,
        ) {
          assert.equal(type, "subscribe_entities");
          assert.ok(fields.entity_ids.length);
          return new Promise<() => void>((resolve, reject) => {
            const sub = {
              home,
              ids: fields.entity_ids,
              send,
              ack: () =>
                resolve(() => {
                  sub.stopped = true;
                }),
              fail: () => reject(Error("denied")),
              stopped: false,
            };
            subscriptions.push(sub);
          });
        },
      },
    } as unknown as Remote;
  }
  let changes = 0;
  const list = watchList(
    {
      get: <T>(key: string) => storage.get(key) as T,
      async update(key, value) {
        storage.set(key, value);
      },
    },
    () => changes++,
  );
  list.connect(remote("house"));
  return { list, subscriptions, storage, remote, changes: () => changes };
}

test("watch only visible pins, apply Core snapshots and patches, retain no state on disk", async () => {
  const { list, subscriptions, storage } = host();
  await Promise.all([list.toggle(lamp), list.toggle(fan)]);
  assert.equal(subscriptions.length, 0);
  list.visible(true);
  assert.equal(list.status(), "connecting");
  const [sub] = subscriptions;
  assert.deepEqual(sub.ids, [lamp, fan]);
  sub.send({
    a: {
      [lamp]: {
        s: "on",
        a: { brightness: 128, friendly_name: "Hall", token: "private" },
        lc: 20,
        lu: 25,
      },
      "switch.unrelated": { s: "on" },
    },
  });
  sub.ack();
  await tick();
  assert.equal(list.status(), "live");
  assert.equal(list.states().size, 2);
  assert.equal(list.states().get(fan), undefined);
  assert.equal(list.states().get(lamp)?.name, "Hall");
  assert.deepEqual(list.states().get(lamp)?.attributeNames, [
    "friendly_name",
    "brightness",
  ]);
  sub.send({
    c: {
      [lamp]: {
        "+": { a: { brightness: 10 }, lu: 27 },
        "-": { a: ["friendly_name"] },
      },
    },
  });
  assert.equal(list.states().get(lamp)?.name, undefined);
  assert.equal(list.states().get(lamp)?.updated, new Date(27000).toISOString());
  sub.send({ c: { [lamp]: { "+": { s: "off", lc: 30 } } } });
  assert.equal(list.states().get(lamp)?.updated, undefined);
  assert.equal(list.states().get(lamp)?.changed, new Date(30000).toISOString());
  sub.send({ a: { [fan]: { s: "on", a: { percentage: 50 } } } });
  sub.send({ r: [lamp] });
  assert.equal(list.states().get(lamp), undefined);
  assert.equal(list.states().get(fan)?.state, "on");
  assert.deepEqual([...storage.values()], [[lamp, fan]]);
  list.visible(false);
  assert.equal(sub.stopped, true);
  assert.equal(list.states().size, 0);
  list.visible(true);
  assert.equal(subscriptions.length, 2);
  list.dispose();
});

test("ignore old callbacks and release late subscriptions across homes and disposal", async () => {
  const { list, subscriptions, remote, changes } = host();
  list.visible(true);
  await list.toggle(lamp);
  list.connect(remote("cabin"));
  assert.deepEqual(list.ids(), []);
  await list.toggle(fan);
  const [old, active] = subscriptions;
  const count = changes();
  old.send({ a: { [lamp]: { s: "on" } } });
  old.ack();
  await tick();
  assert.equal(old.stopped, true);
  assert.equal(changes(), count);
  active.fail();
  await tick();
  assert.equal(list.status(), "unavailable");
  list.connect(remote("house"));
  assert.deepEqual(list.ids(), [lamp]);
  list.dispose();
  subscriptions[2].ack();
  await tick();
  assert.equal(subscriptions[2].stopped, true);
  assert.equal(list.status(), "paused");
});

test("reject invalid IDs and overflow, never send an empty filter", async () => {
  const { list, subscriptions } = host();
  await assert.rejects(list.toggle("all"));
  list.visible(true);
  await list.toggle(fan);
  await list.toggle(fan);
  assert.equal(subscriptions.length, 1);
  list.visible(false);
  for (let i = 0; i < 50; i++) await list.toggle("sensor.item_" + i);
  await assert.rejects(list.toggle(lamp), /50/);
  list.connect();
  await assert.rejects(list.toggle(fan));
});
