import assert from "node:assert/strict";
import test from "node:test";

import type { Remote } from "../../../../src/connection/session.ts";
import { watchCapabilities } from "../../../../src/editor/validation/capabilities/watch.ts";

const lamp = { id: "light.hall", state: "on" };

function host() {
  const subscriptions: {
    ids: string[];
    send: (event: unknown) => void;
    ack: () => void;
    fail: () => void;
    stopped: boolean;
  }[] = [];
  const remote = {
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
  let changes = 0;
  const watch = watchCapabilities(() => changes++);
  return { watch, remote, subscriptions, changes: () => changes };
}

test("filter distinct known entities and stop when the selection clears", async () => {
  const { remote, watch, subscriptions } = host();
  const entities = Array.from({ length: 101 }, (_, i) => ({
    id: "sensor.item_" + i,
    state: "0",
  }));
  watch.follow(undefined, entities);
  watch.follow(remote, []);
  watch.follow(remote, [{ ...lamp, id: "all" }]);
  assert.equal(subscriptions.length, 0);
  watch.follow(remote, [entities[0], ...entities]);
  const [sub] = subscriptions;
  assert.deepEqual(
    sub.ids,
    entities
      .slice(0, 100)
      .map((e) => e.id)
      .sort(),
  );
  watch.follow(remote, entities.slice(0, 100).reverse());
  sub.ack();
  await Promise.resolve();
  watch.follow(remote, []);
  assert.equal(sub.stopped, true);
  assert.equal(subscriptions.length, 1);
});

test("ignore readings and ordinary state changes, track each capability", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote, watch, subscriptions, changes } = host();
  watch.follow(remote, [
    { ...lamp, colorModes: ["rgb"], actionOptions: { effect_list: ["a"] } },
  ]);
  const [{ send }] = subscriptions;
  function patch(value: unknown) {
    send({ c: { [lamp.id]: { "+": value } } });
    t.mock.timers.tick(500);
  }
  send({
    a: {
      [lamp.id]: {
        s: "off",
        a: { supported_color_modes: ["rgb"], effect_list: ["a"] },
      },
    },
  });
  patch({ s: "on", a: { brightness: 42, friendly_name: "New" } });
  assert.equal(changes(), 0);
  patch({ s: "unknown" });
  patch({ s: "unavailable" });
  assert.equal(changes(), 1);
  patch({ s: "off" });
  assert.equal(changes(), 2);
  for (const a of [
    { supported_features: 4 },
    { device_class: "light" },
    { supported_color_modes: ["xy"] },
    { effect_list: ["b"] },
    { options: ["c"] },
  ]) {
    const before = changes();
    patch({ a });
    assert.equal(changes(), before + 1);
    patch({ a });
    assert.equal(changes(), before + 1);
  }
  watch.dispose();
});

test("compare the initial snapshot and coalesce bursts including removals", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote, watch, subscriptions, changes } = host();
  watch.follow(remote, [lamp]);
  const [{ send }] = subscriptions;
  send({ a: { [lamp.id]: { s: "on", a: { supported_features: 2 } } } });
  t.mock.timers.tick(500);
  assert.equal(changes(), 1);
  send({ r: [lamp.id] });
  send({ a: { [lamp.id]: { s: "unavailable" } } });
  t.mock.timers.tick(500);
  assert.equal(changes(), 2);
  watch.follow(remote, [{ ...lamp, id: "light.other" }]);
  subscriptions[1].send({ a: {} });
  t.mock.timers.tick(500);
  assert.equal(changes(), 3);
  watch.dispose();
});

test("discard stale events, pending notifications and late subscriptions", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote, watch, subscriptions, changes } = host();
  const other = { ...remote };
  watch.follow(remote, [lamp]);
  const [old] = subscriptions;
  old.send({ a: {} });
  watch.follow(other, [lamp]);
  old.ack();
  old.send({ a: { [lamp.id]: { s: "on" } } });
  subscriptions[1].fail();
  await Promise.resolve();
  watch.follow(other, [lamp]);
  const active = subscriptions[2];
  active.send({ a: {} });
  watch.dispose();
  active.ack();
  await Promise.resolve();
  watch.follow(remote, [lamp]);
  t.mock.timers.tick(500);
  assert.equal(old.stopped, true);
  assert.equal(active.stopped, true);
  assert.equal(subscriptions.length, 3);
  assert.equal(changes(), 0);
});

test("number range and unit changes refresh capabilities without following the reading", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { remote, watch, subscriptions, changes } = host();
  const id = "number.offset";
  const bounds = { min: 0, max: 10, step: 0.5 };
  watch.follow(remote, [{ id, state: "1", bounds, unit: "°C" }]);
  const [{ send }] = subscriptions;
  send({
    a: { [id]: { s: "2", a: { ...bounds, unit_of_measurement: "°C" } } },
  });
  t.mock.timers.tick(100);
  assert.equal(changes(), 0);
  for (const a of [{ min: -1 }, { max: 20 }, { unit_of_measurement: "°F" }]) {
    const before = changes();
    send({ c: { [id]: { "+": { a } } } });
    t.mock.timers.tick(100);
    assert.equal(changes(), before + 1);
  }
  send({ c: { [id]: { "-": { a: ["max"] } } } });
  t.mock.timers.tick(100);
  assert.equal(changes(), 4);
  watch.dispose();
});
