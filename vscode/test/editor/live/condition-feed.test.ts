import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import { conditionFeed } from "../../../src/editor/live/condition-feed.ts";
import {
  conditionRule,
  conditionValues,
} from "../../../src/editor/live/condition-rule.ts";
import type { EditorClient } from "../../../src/protocol/client.ts";

function fixture(repaint = () => {}) {
  const calls: {
    fields: unknown;
    send: (event: unknown) => void;
    closed: boolean;
  }[] = [];
  const client: Pick<EditorClient, "subscribe"> = {
    async subscribe(type, fields, send) {
      assert.equal(type, "subscribe_entities");
      const call = { fields, send, closed: false };
      calls.push(call);
      await setImmediate();
      return () => {
        call.closed = true;
      };
    },
  };
  const feed = conditionFeed(repaint);
  return { calls, client, feed };
}

const lux = {
  condition: "numeric_state",
  entity_id: "input_number.hallway_lux",
  below: "sensor.limit",
};

test("share a filtered subscription and update measurements independently of verdicts", async () => {
  const { calls, client, feed } = fixture();
  feed.follow(client, [lux, lux]);
  feed.follow(client, [{ ...lux, above: 0 }]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].fields, {
    entity_ids: ["input_number.hallway_lux", "sensor.limit"],
  });
  const send = calls[0].send;
  send({
    a: {
      "input_number.hallway_lux": { s: "12", a: { unit_of_measurement: "lx" } },
      "sensor.limit": { s: "20" },
    },
  });
  assert.equal(conditionValues(lux, feed.values())[0].value, "12 lx");
  send({ c: { "input_number.hallway_lux": { "+": { s: "18" } } } });
  assert.equal(conditionValues(lux, feed.values())[0].value, "18 lx");
  send({ r: ["sensor.limit"] });
  assert.equal(feed.values().length, 1);
  await setImmediate();
  feed.follow(client, []);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].closed);
  assert.deepEqual(feed.values(), []);
});

test("swapping homes rejects late snapshots and closes delayed subscriptions", async () => {
  const { calls, client, feed } = fixture();
  feed.follow(client, []);
  feed.follow(client, [lux]);
  feed.follow({ ...client }, [lux]);
  calls[0].send({ a: { "sensor.limit": { s: "13" } } });
  assert.deepEqual(feed.values(), []);
  feed.follow(undefined, []);
  await setImmediate();
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.closed));
});

test("only helper comparisons add an entity from a state literal", () => {
  const { calls, client, feed } = fixture();
  const state = {
    condition: "state",
    entity_id: "sensor.room",
    state: ["2.0", "off", "input_select.target"],
  };
  feed.follow(client, [state]);
  assert.deepEqual(calls[0].fields, {
    entity_ids: ["input_select.target", "sensor.room"],
  });
  assert.match(conditionRule(state)!, /current value of Target/);
  feed.follow(undefined, []);
});

test("the feed only follows entities used in the rule, never quoted decimals", () => {
  const { calls, client, feed } = fixture();
  feed.follow(client, [{ ...lux, below: "19.5" }]);
  assert.deepEqual(calls[0].fields, {
    entity_ids: ["input_number.hallway_lux"],
  });
  feed.follow(undefined, []);
});

test("publish the first reading synchronously per subscription and coalesce later events", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const painted: string[] = [];
  const { client, calls, feed } = fixture(() => {
    painted.push(conditionValues(lux, feed.values())[0]?.value ?? "empty");
  });
  const id = "input_number.hallway_lux";
  feed.follow(client, [lux]);
  calls[0].send({ a: { [id]: { s: "12", a: { unit_of_measurement: "lx" } } } });
  assert.deepEqual(painted, ["empty", "12 lx"]);
  for (const s of ["13", "14"]) calls[0].send({ c: { [id]: { "+": { s } } } });
  assert.equal(painted.length, 2);
  t.mock.timers.tick(100);
  assert.deepEqual(painted, ["empty", "12 lx", "14 lx"]);
  calls[0].send({ c: { [id]: { "+": { s: "15" } } } });
  feed.follow({ ...client }, [lux]);
  calls[1].send({ a: { [id]: { s: "18", a: { unit_of_measurement: "lx" } } } });
  assert.deepEqual(painted.slice(3), ["empty", "18 lx"]);
  t.mock.timers.tick(100);
  assert.equal(painted.length, 5);
  feed.follow(undefined, []);
});
