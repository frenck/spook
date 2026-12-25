import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { Remote } from "../../../src/connection/session.ts";
import { pickerFeed } from "../../../src/editor/explore/picker-feed.ts";
import type { Leaf } from "../../../src/editor/explore/tree/inventory.ts";

function leaf(id: string): Leaf {
  return {
    kind: "entity",
    id,
    name: id,
    labels: [],
    search: id,
    entity: { id, state: "old" },
  };
}

function host(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls: {
    ids: string[];
    send: (event: unknown) => void;
    accept: () => void;
    reject: () => void;
  }[] = [];
  let stops = 0;
  let changes = 0;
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
          calls.push({
            ids: fields.entity_ids,
            send,
            accept: () => resolve(() => stops++),
            reject,
          });
        });
      },
    },
  } as unknown as Remote;
  const feed = pickerFeed(remote, () => changes++);
  t.after(() => feed.dispose());
  return {
    feed,
    calls,
    stops: () => stops,
    changes: () => changes,
    tick: () => t.mock.timers.tick(250),
  };
}

const lamp = leaf("light.lamp");
const temp = leaf("sensor.temperature");

test("debounce filters and follow only distinct enabled IDs among the first 250 rows", (t) => {
  const { feed, calls, tick } = host(t);
  feed.follow([leaf("invalid"), { ...lamp, disabled: true }]);
  tick();
  assert.equal(calls.length, 0);
  feed.follow([lamp]);
  feed.follow([]);
  tick();
  assert.equal(calls.length, 0);
  feed.follow([lamp]);
  feed.follow([temp, temp, { ...lamp, disabled: true }]);
  tick();
  assert.deepEqual(
    calls.map((c) => c.ids),
    [[temp.id]],
  );
  const rows = Array.from({ length: 251 }, (_, i) => leaf("sensor.test_" + i));
  feed.follow(rows);
  tick();
  assert.equal(calls[1].ids.length, 250);
  assert.ok(!calls[1].ids.includes("sensor.test_250"));
  feed.follow(rows.slice(0, 250).reverse());
  tick();
  assert.equal(calls.length, 2);
});

test("show compact updates and removals without changing the original leaf", async (t) => {
  const { feed, calls, tick, changes, stops } = host(t);
  feed.follow([temp]);
  tick();
  const sub = calls[0];
  sub.accept();
  await Promise.resolve();
  sub.send({ a: { [temp.id]: { s: "12", a: { unit_of_measurement: "°C" } } } });
  const first = feed.current(temp);
  sub.send({ c: { [temp.id]: { "+": { s: "13" } } } });
  assert.equal(first.entity?.state, "12");
  assert.equal(feed.current(temp).entity?.state, "13");
  assert.equal(feed.current(temp).entity?.unit, "°C");
  assert.equal(temp.entity?.state, "old");
  assert.equal(feed.current(lamp), lamp);
  sub.send({ r: [temp.id] });
  assert.equal(feed.current(temp).entity, undefined);
  assert.equal(changes(), 3);
  feed.follow([]);
  assert.equal(stops(), 1);
  assert.equal(feed.current(temp), temp);
  feed.dispose();
  assert.equal(stops(), 1);
});

test("retire listeners immediately and release acknowledgements arriving after filter changes or disposal", async (t) => {
  const { feed, calls, tick, changes, stops } = host(t);
  feed.follow([lamp, temp]);
  tick();
  feed.follow([lamp]);
  calls[0].send({ a: { [lamp.id]: { s: "stale" } } });
  calls[0].accept();
  tick();
  feed.dispose();
  calls[1].send({ a: { [lamp.id]: { s: "late" } } });
  calls[1].accept();
  await Promise.resolve();
  assert.equal(stops(), 2);
  assert.equal(changes(), 0);
  assert.equal(feed.current(lamp), lamp);
  feed.follow([temp]);
  tick();
  assert.equal(calls.length, 2);
});

test("discard early readings if the subscription is denied", async (t) => {
  const { feed, calls, tick, changes } = host(t);
  feed.follow([lamp]);
  tick();
  const sub = calls[0];
  sub.send({ a: { [lamp.id]: { s: "on" } } });
  sub.reject();
  await Promise.resolve();
  sub.send({ a: { [lamp.id]: { s: "off" } } });
  assert.equal(changes(), 2);
  assert.equal(feed.current(lamp), lamp);
});

test("retry a denied subscription only on the next search for the same IDs", async (t) => {
  const { feed, calls, tick } = host(t);
  feed.follow([lamp, temp]);
  tick();
  calls[0].reject();
  await Promise.resolve();
  tick();
  assert.equal(calls.length, 1);
  feed.follow([temp, lamp]);
  tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].ids, calls[0].ids);
  calls[1].accept();
  await Promise.resolve();
  calls[1].send({ a: { [lamp.id]: { s: "on" } } });
  assert.equal(feed.current(lamp).entity?.state, "on");
});

test("a late rejection leaves the replacement subscription alone", async (t) => {
  const { feed, calls, tick } = host(t);
  feed.follow([lamp]);
  tick();
  feed.follow([temp]);
  tick();
  calls[0].reject();
  await Promise.resolve();
  feed.follow([temp]);
  tick();
  assert.equal(calls.length, 2);
});

test("filter changes keep overlapping readings until the replacement snapshot accounts for missing IDs", (t) => {
  const { feed, calls, tick, changes } = host(t);
  const door = leaf("binary_sensor.door");
  feed.follow([lamp, temp]);
  tick();
  calls[0].send({ a: { [lamp.id]: { s: "on" }, [temp.id]: { s: "21" } } });
  feed.follow([lamp, door]);
  assert.equal(feed.current(lamp).entity?.state, "on");
  assert.equal(feed.current(temp), temp);
  tick();
  calls[0].send({ a: { [lamp.id]: { s: "stale" } } });
  assert.equal(feed.current(lamp).entity?.state, "on");
  calls[1].send({ a: { [door.id]: { s: "off" } } });
  assert.equal(feed.current(lamp).entity, undefined);
  assert.equal(feed.current(door).entity?.state, "off");
  calls[1].send({ a: { [lamp.id]: { s: "off" } } });
  assert.equal(feed.current(lamp).entity?.state, "off");
  assert.equal(feed.current(door).entity?.state, "off");
  assert.equal(changes(), 3);
});

test("an empty replacement snapshot supersedes retained values across rapid filters", (t) => {
  const { feed, calls, tick } = host(t);
  feed.follow([temp]);
  tick();
  calls[0].send({ a: { [temp.id]: { s: "22" } } });
  feed.follow([temp, lamp]);
  feed.follow([temp]);
  tick();
  assert.equal(feed.current(temp).entity?.state, "22");
  calls[1].send({ a: {} });
  assert.equal(feed.current(temp).entity, undefined);
  feed.follow([]);
  assert.equal(feed.current(temp), temp);
});
