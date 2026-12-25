import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";

import type { Remote } from "../../../../src/connection/session.ts";
import {
  clearEntityWatches,
  watchList,
} from "../../../../src/editor/explore/tree/watch.ts";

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
      address: home,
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
  const state = {
    get: <T>(key: string) => storage.get(key) as T,
    async update(key: string, value: unknown) {
      if (value === undefined) storage.delete(key);
      else storage.set(key, value);
    },
  };
  const list = watchList(state, () => changes++);
  list.connect(remote("house"));
  return {
    list,
    subscriptions,
    storage,
    state,
    remote,
    changes: () => changes,
  };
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

test("a drop keeps the last states as past until the home sends fresh ones", async () => {
  const { list, subscriptions, remote } = host();
  await list.toggle(lamp);
  list.visible(true);
  subscriptions[0].send({ a: { [lamp]: { s: "on" } } });
  list.lose();
  assert.equal(list.status(), "past");
  assert.equal(list.states().get(lamp)?.state, "on");
  subscriptions[0].send({ c: { [lamp]: { "+": { s: "off" } } } });
  assert.equal(list.states().get(lamp)?.state, "on");
  assert.deepEqual(list.ids(), [lamp]);

  list.connect(remote("house"));
  assert.equal(subscriptions.length, 2);
  assert.equal(list.status(), "past");
  assert.equal(list.states().get(lamp)?.state, "on");
  subscriptions[1].send({ a: { [lamp]: { s: "off" } } });
  assert.equal(list.status(), "live");
  assert.equal(list.states().get(lamp)?.state, "off");

  list.lose();
  list.connect(undefined);
  assert.equal(list.states().size, 0);
  assert.deepEqual(list.ids(), []);
  list.dispose();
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

test("queued additions preserve existing watches without restarting their feed", async () => {
  const { list, subscriptions, storage } = host();
  list.visible(true);
  await Promise.all([
    list.add(lamp),
    list.add(lamp),
    list.add(fan),
    list.add(lamp),
  ]);
  assert.deepEqual(list.ids(), [lamp, fan]);
  assert.deepEqual([...storage.values()], [[lamp, fan]]);
  assert.equal(subscriptions.length, 2);
  await Promise.all([list.toggle(lamp, true), list.add(lamp), list.add(lamp)]);
  assert.deepEqual(list.ids(), [fan, lamp]);
  list.dispose();
});

test("adding respects the selected home, validity and limit even when full", async () => {
  const { list, storage, remote } = host();
  const stale = list.add(lamp);
  list.connect(remote("cabin"));
  await assert.rejects(stale, /Connect/);
  assert.equal(storage.size, 0);
  await assert.rejects(list.add("all"), /valid entity/);
  for (let i = 0; i < 50; i++) await list.add("sensor.item_" + i);
  await list.add("sensor.item_0");
  await assert.rejects(list.add(fan), /50/);
  assert.equal(list.ids().length, 50);
  list.dispose();
  await assert.rejects(list.add(lamp), /Connect/);
});

test("forgetting a home clears its watches after the last in-flight write", async () => {
  const { list, state, storage, remote } = host();
  list.connect(remote("cabin"));
  await list.add(fan);
  list.connect(remote("house"));
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const update = state.update;
  const writes: unknown[] = [];
  state.update = async (key, value) => {
    writes.push(value);
    if (value !== undefined) await pending;
    await update(key, value);
  };
  const adding = list.add(lamp);
  await tick();
  list.connect();
  const clearing = clearEntityWatches(state, "house");
  await tick();
  assert.deepEqual(writes, [[lamp]]);
  finish();
  await Promise.all([adding, clearing]);
  assert.deepEqual(writes, [[lamp], undefined]);
  assert.deepEqual([...storage.values()], [[fan]]);
  list.connect(remote("house"));
  assert.deepEqual(list.ids(), []);
  list.dispose();
});

test("reconnecting during sign-out never subscribes to old or pending watches", async () => {
  const { list, state, remote, subscriptions } = host();
  await list.add(lamp);
  const update = state.update;
  state.update = async (key, value) => {
    await tick();
    await update(key, value);
  };
  const adding = list.add(fan);
  await Promise.resolve();
  list.connect();
  const clearing = clearEntityWatches(state, "house");
  list.visible(true);
  list.connect(remote("house"));
  assert.deepEqual(list.ids(), []);
  await Promise.all([adding, clearing]);
  assert.deepEqual(list.ids(), []);
  assert.deepEqual(subscriptions, []);
  list.dispose();
});

test("ordinary reconnect restores pending watches before adding new ones", async () => {
  const { list, remote, subscriptions } = host();
  list.visible(true);
  const adding = list.add(lamp);
  await Promise.resolve();
  list.connect(remote("house"));
  assert.equal(subscriptions.length, 0);
  await Promise.all([adding, list.add(fan)]);
  assert.deepEqual(
    subscriptions.map((sub) => sub.ids),
    [[lamp], [lamp, fan]],
  );
  list.dispose();
});

test("a failed watch update does not block clearing on sign out", async () => {
  const { list, state, storage } = host();
  await list.add(lamp);
  const update = state.update;
  state.update = async (key, value) => {
    if (value !== undefined) throw new Error("Write failed");
    await update(key, value);
  };
  await assert.rejects(list.add(fan), /Write failed/);
  list.connect();
  await clearEntityWatches(state, "house");
  assert.equal(storage.size, 0);
});

test("adding after another window clears watches keeps only the new pin", async () => {
  const { list, state, storage, subscriptions } = host();
  list.visible(true);
  await list.add(lamp);
  const old = subscriptions[0];
  old.ack();
  await clearEntityWatches({ ...state }, "house");
  await list.add(fan);
  assert.deepEqual(list.ids(), [fan]);
  assert.deepEqual([...storage.values()], [[fan]]);
  assert.ok(old.stopped);
  assert.deepEqual(
    subscriptions.map((sub) => sub.ids),
    [[lamp], [fan]],
  );
  list.dispose();
});

test("stale toggles cannot recreate cleared pins or remove another window's additions", async () => {
  const { list, state, storage, subscriptions, remote } = host();
  const other = watchList({ ...state }, () => {});
  other.connect(remote("house"));
  list.visible(true);
  await list.add(lamp);
  const old = subscriptions[0];
  old.ack();
  old.send({ a: { [lamp]: { s: "on" } } });
  await clearEntityWatches({ ...state }, "house");
  await assert.rejects(list.toggle(lamp), /changed/);
  assert.equal(storage.size, 0);
  assert.deepEqual(list.ids(), []);
  assert.equal(list.states().size, 0);
  assert.ok(old.stopped);
  assert.equal(subscriptions.length, 1);
  await other.add(fan);
  await assert.rejects(list.toggle(fan), /changed/);
  assert.deepEqual(list.ids(), [fan]);
  assert.deepEqual([...storage.values()], [[fan]]);
  assert.deepEqual(subscriptions[1].ids, [fan]);
  await Promise.all([list.toggle(fan), list.toggle(fan)]);
  assert.deepEqual(list.ids(), [fan]);
  list.dispose();
  other.dispose();
});

test("idempotent operations refresh externally changed pins without overwriting them", async () => {
  const { list, state, storage, remote } = host();
  const other = watchList({ ...state }, () => {});
  other.connect(remote("house"));
  await list.add(lamp);
  await other.add(fan);
  await list.add(fan);
  assert.deepEqual(list.ids(), [lamp, fan]);
  await other.toggle(lamp, true);
  await list.toggle(lamp, true);
  assert.deepEqual(list.ids(), [fan]);
  assert.deepEqual([...storage.values()], [[fan]]);
  list.dispose();
  other.dispose();
});

test("queued moves preserve live readings and persist the new order per home", async () => {
  const { list, subscriptions, remote, changes } = host();
  const script = "script.dinner";
  await Promise.all([list.add(lamp), list.add(fan), list.add(script)]);
  list.visible(true);
  const [sub] = subscriptions;
  sub.ack();
  sub.send({ a: { [lamp]: { s: "on" } } });
  const count = changes();
  await Promise.all([list.move(script, -1), list.move(script, -1)]);
  assert.deepEqual(list.ids(), [script, lamp, fan]);
  await list.move(script, -1);
  await list.move(fan, 1);
  assert.equal(changes(), count + 2);
  await list.move(lamp, 1);
  assert.deepEqual(list.ids(), [script, fan, lamp]);
  assert.equal(list.status(), "live");
  assert.equal(list.states().get(lamp)?.state, "on");
  sub.send({ c: { [lamp]: { "+": { s: "off" } } } });
  assert.equal(list.states().get(lamp)?.state, "off");
  assert.equal(sub.stopped, false);
  assert.equal(subscriptions.length, 1);
  list.connect(remote("cabin"));
  assert.deepEqual(list.ids(), []);
  list.connect(remote("house"));
  assert.deepEqual(list.ids(), [script, fan, lamp]);
  list.dispose();
});

test("a stale move refreshes saved order or membership without overwriting it", async () => {
  const { list, state, remote, subscriptions, storage } = host();
  await Promise.all([list.add(lamp), list.add(fan)]);
  const other = watchList(state, () => {});
  other.connect(remote("house"));
  list.visible(true);
  const [sub] = subscriptions;
  sub.ack();
  sub.send({ a: { [fan]: { s: "on" } } });
  await other.move(fan, -1);
  await assert.rejects(list.move(lamp, -1), /changed/);
  assert.deepEqual([...storage.values()], [[fan, lamp]]);
  assert.deepEqual(list.ids(), [fan, lamp]);
  assert.equal(list.states().get(fan)?.state, "on");
  assert.equal(subscriptions.length, 1);
  await other.toggle(fan, true);
  await assert.rejects(list.move(fan, 1), /changed/);
  assert.deepEqual([...storage.values()], [[lamp]]);
  assert.deepEqual(list.ids(), [lamp]);
  assert.equal(sub.stopped, true);
  assert.deepEqual(subscriptions[1].ids, [lamp]);
  other.dispose();
  list.dispose();
});

test("failed moves leave order intact and queued moves respect home switches", async () => {
  const { list, state, remote, storage } = host();
  await Promise.all([list.add(lamp), list.add(fan)]);
  const update = state.update;
  state.update = async () => {
    throw new Error("Write failed");
  };
  await assert.rejects(list.move(fan, -1), /Write failed/);
  assert.deepEqual(list.ids(), [lamp, fan]);
  state.update = update;
  await list.move(fan, -1);
  const pending = list.move(fan, 1);
  list.connect(remote("cabin"));
  await assert.rejects(pending, /Connect/);
  assert.deepEqual(list.ids(), []);
  assert.deepEqual([...storage.values()], [[fan, lamp]]);
  list.dispose();
});
